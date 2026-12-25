/**
 * LaboPocket Pro — Module Rapports d'Activité & Exports (PDF Officiel A4 & Excel .xlsx)
 */

class LaboReports {
  constructor() {
    this.cachedLogoDataUrl = null;
  }

  /**
   * Calcule le numéro de semaine ISO (1..53) d'une date donnée.
   */
  getISOWeekInfo(date) {
    const tmp = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((tmp - yearStart) / 86400000 + 1) / 7);
    return { year: tmp.getUTCFullYear(), week: weekNo };
  }

  /**
   * Retourne les bornes [startDate, endDate] d'une semaine ISO (lundi 00:00 -> dimanche 23:59:59).
   */
  getISOWeekRange(year, week) {
    const simple = new Date(year, 0, 1 + (week - 1) * 7);
    const dow = simple.getDay();
    const monday = new Date(simple);
    if (dow <= 4 && dow > 0) {
      monday.setDate(simple.getDate() - dow + 1);
    } else {
      monday.setDate(simple.getDate() + (dow === 0 ? 1 : 8 - dow));
    }
    monday.setHours(0, 0, 0, 0);

    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    sunday.setHours(23, 59, 59, 999);
    return { start: monday, end: sunday };
  }

  /**
   * Calcule la plage temporelle et le libellé lisible selon les filtres actifs.
   */
  computePeriodRange(filters) {
    const { periodMode, dailyDate, weekYear, weekNum, monthIndex, monthYear, yearValue, customStart, customEnd } = filters;

    if (periodMode === 'daily') {
      const base = dailyDate ? new Date(`${dailyDate}T00:00:00`) : new Date();
      const start = new Date(base);
      start.setHours(0, 0, 0, 0);
      const end = new Date(base);
      end.setHours(23, 59, 59, 999);
      return {
        start,
        end,
        label: `Journée du ${start.toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}`
      };
    }

    if (periodMode === 'weekly') {
      const y = Number(weekYear) || new Date().getFullYear();
      const w = Number(weekNum) || 1;
      const { start, end } = this.getISOWeekRange(y, w);
      return {
        start,
        end,
        label: `Semaine S${String(w).padStart(2, '0')} (${y}) — du ${start.toLocaleDateString('fr-FR')} au ${end.toLocaleDateString('fr-FR')}`
      };
    }

    if (periodMode === 'monthly') {
      const y = Number(monthYear) || new Date().getFullYear();
      const m = Number(monthIndex);
      const start = new Date(y, m, 1, 0, 0, 0, 0);
      const end = new Date(y, m + 1, 0, 23, 59, 59, 999);
      const monthName = start.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
      return {
        start,
        end,
        label: `Mois de ${monthName.charAt(0).toUpperCase() + monthName.slice(1)}`
      };
    }

    if (periodMode === 'yearly') {
      const y = Number(yearValue) || new Date().getFullYear();
      const start = new Date(y, 0, 1, 0, 0, 0, 0);
      const end = new Date(y, 11, 31, 23, 59, 59, 999);
      return {
        start,
        end,
        label: `Année complète ${y}`
      };
    }

    // Personnalisé
    const start = customStart ? new Date(`${customStart}T00:00:00`) : new Date(new Date().getFullYear(), 0, 1);
    const end = customEnd ? new Date(`${customEnd}T23:59:59.999`) : new Date();
    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
    return {
      start,
      end,
      label: `Du ${start.toLocaleDateString('fr-FR')} au ${end.toLocaleDateString('fr-FR')}`
    };
  }

  getMovementTypeLabel(type) {
    if (type === 'ENTREE_LABO') return 'Entrée Labo';
    if (type === 'PERIME_RETOUR') return 'Retour / Périmé';
    return 'Remise Praticien';
  }

  /**
   * Filtre les mouvements (Tous, Remises, Entrées, Retours) et produit les statistiques agrégées.
   */
  buildReportData(movements, filters) {
    const range = this.computePeriodRange(filters);
    const typeFilter = filters.movementType || 'all';

    const rows = movements.filter((m) => {
      if (typeFilter !== 'all' && m.typeMouvement !== typeFilter) return false;
      const dt = new Date(m.dateHeure);
      if (dt < range.start || dt > range.end) return false;
      if (filters.medicamentId && m.medicamentId !== filters.medicamentId) return false;
      if (filters.profession) {
        if (m.typeMouvement !== 'REMISE_PRATICIEN' || m.praticienProfessionSnapshot !== filters.profession) return false;
      }
      if (filters.praticienId) {
        if (m.typeMouvement !== 'REMISE_PRATICIEN' || m.praticienId !== filters.praticienId) return false;
      }
      return true;
    });

    rows.sort((a, b) => new Date(b.dateHeure) - new Date(a.dateHeure));

    let totalBoxes = 0;
    let totalInBoxes = 0;
    let totalReturnBoxes = 0;
    const uniquePractitioners = new Set();
    const byProfession = {};
    const byMedication = {};

    for (const row of rows) {
      const qty = Number(row.quantite) || 0;
      if (row.typeMouvement === 'ENTREE_LABO') {
        totalInBoxes += qty;
      } else if (row.typeMouvement === 'PERIME_RETOUR') {
        totalReturnBoxes += qty;
      } else {
        totalBoxes += qty;
        if (row.praticienId) {
          uniquePractitioners.add(row.praticienId);
        }
        const profKey = row.praticienSpecialiteSnapshot
          ? `${row.praticienProfessionSnapshot} (${row.praticienSpecialiteSnapshot})`
          : row.praticienProfessionSnapshot || 'Non précisé';
        byProfession[profKey] = (byProfession[profKey] || 0) + qty;
      }

      const medKey = `${row.medicamentNomSnapshot} — Lot ${row.numeroLot || 'N/A'}`;
      byMedication[medKey] = (byMedication[medKey] || 0) + qty;
    }

    return {
      periodLabel: range.label,
      movementType: typeFilter,
      rows,
      stats: {
        totalBoxes,
        totalInBoxes,
        totalReturnBoxes,
        uniquePractitionersCount: uniquePractitioners.size,
        totalLines: rows.length,
        byProfession,
        byMedication
      }
    };
  }

  formatDateTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return `${d.toLocaleDateString('fr-FR')} ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
  }

  async _getLogoDataUrl() {
    if (this.cachedLogoDataUrl) return this.cachedLogoDataUrl;
    try {
      const resp = await fetch('./assets/logo.png');
      const blob = await resp.blob();
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.readAsDataURL(blob);
      });
      this.cachedLogoDataUrl = dataUrl;
      return dataUrl;
    } catch (e) {
      return null;
    }
  }

  /**
   * Génère le Rapport PDF Officiel A4 avec en-tête laboratoire, tableau structuré,
   * synthèse statistique et encadré signature/cachet.
   */
  async exportPDF(reportData, profile) {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      throw new Error('Bibliothèque jsPDF indisponible. Vérifiez votre connexion pour le premier chargement.');
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();

    // Bandeau En-tête Bleu Nuit + Or
    doc.setFillColor(26, 43, 76);
    doc.rect(0, 0, pageW, 34, 'F');
    doc.setFillColor(197, 155, 39);
    doc.rect(0, 34, pageW, 1.5, 'F');

    const logoDataUrl = await this._getLogoDataUrl();
    if (logoDataUrl) {
      doc.addImage(logoDataUrl, 'PNG', 12, 5, 24, 24);
    }

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text(profile.laboratoireNom || 'Laboratoire Pharmaceutique', 41, 13);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(223, 184, 72);
    doc.text('RAPPORT OFFICIEL DE TRAÇABILITÉ DES ÉCHANTILLONS MÉDICAUX', 41, 19.5);

    doc.setTextColor(226, 232, 240);
    doc.setFontSize(8.8);
    doc.text(
      `Délégué : ${profile.nomComplet || ''}  |  Matricule : ${profile.matricule || '-'}  |  Zone : ${profile.zoneGeographique || '-'}`,
      41,
      26.5
    );

    // Cartouche Période & Résumé
    doc.setTextColor(30, 41, 59);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(12, 40, pageW - 24, 18, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text(`Période : ${reportData.periodLabel}`, 16, 47);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(
      `Remises : ${reportData.stats.totalBoxes} btes  |  Entrées : +${reportData.stats.totalInBoxes}  |  Retours : ${reportData.stats.totalReturnBoxes}  |  Praticiens : ${reportData.stats.uniquePractitionersCount}  |  Édité le ${new Date().toLocaleDateString('fr-FR')}`,
      16,
      53.5
    );

    // Tableau des mouvements
    const tableBody = reportData.rows.map((r) => {
      const typeLabel = this.getMovementTypeLabel(r.typeMouvement);
      const qtyText = r.typeMouvement === 'ENTREE_LABO' ? `+${r.quantite}` : r.typeMouvement === 'PERIME_RETOUR' ? `-${r.quantite}` : String(r.quantite);
      const benef = r.typeMouvement === 'REMISE_PRATICIEN' ? (r.praticienNomSnapshot || '-') : (r.commentaire || typeLabel);
      const prof = r.typeMouvement === 'REMISE_PRATICIEN' ? `${r.praticienProfessionSnapshot || '-'}\n(${r.praticienSpecialiteSnapshot || '-'})` : 'Stock Délégué';
      const lieu = r.typeMouvement === 'REMISE_PRATICIEN' ? (r.praticienLieuExerciceSnapshot || '-') : (r.laboNom || profile.laboratoireNom || '-');
      return [
        `${this.formatDateTime(r.dateHeure)}\n[${typeLabel}]`,
        `${r.medicamentNomSnapshot}\nLot : ${r.numeroLot || 'N/A'}`,
        qtyText,
        benef,
        prof,
        lieu
      ];
    });

    doc.autoTable({
      startY: 63,
      margin: { left: 12, right: 12 },
      head: [[
        'Date & Type',
        'Médicament (DCI + Lot)',
        'Qté',
        'Bénéficiaire / Motif',
        'Catégorie',
        'Lieu / Labo'
      ]],
      body: tableBody.length ? tableBody : [['—', 'Aucun mouvement enregistré sur cette période', '0', '—', '—', '—']],
      theme: 'grid',
      headStyles: {
        fillColor: [26, 43, 76],
        textColor: [255, 255, 255],
        fontSize: 8.2,
        fontStyle: 'bold'
      },
      bodyStyles: {
        fontSize: 7.9,
        textColor: [30, 41, 59],
        cellPadding: 2.5
      },
      columnStyles: {
        0: { cellWidth: 30 },
        1: { cellWidth: 45 },
        2: { cellWidth: 12, halign: 'center', fontStyle: 'bold' },
        3: { cellWidth: 32 },
        4: { cellWidth: 26 },
        5: { cellWidth: 41 }
      },
      alternateRowStyles: { fillColor: [248, 250, 252] }
    });

    let finalY = doc.lastAutoTable.finalY + 8;

    // Vérifier s'il reste assez de place pour synthèse + signature
    if (finalY > pageH - 65) {
      doc.addPage();
      finalY = 20;
    }

    // Synthèse par médicament & spécialité
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(26, 43, 76);
    doc.text('Synthèse par Médicament :', 12, finalY);
    doc.text('Synthèse par Spécialité / Profession :', 108, finalY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(51, 65, 85);

    const medEntries = Object.entries(reportData.stats.byMedication).slice(0, 6);
    const profEntries = Object.entries(reportData.stats.byProfession).slice(0, 6);

    medEntries.forEach(([label, qty], idx) => {
      doc.text(`• ${label.slice(0, 44)} : ${qty} bte(s)`, 12, finalY + 5 + idx * 4.5);
    });
    profEntries.forEach(([label, qty], idx) => {
      doc.text(`• ${label.slice(0, 42)} : ${qty} bte(s)`, 108, finalY + 5 + idx * 4.5);
    });

    const sigTopY = Math.max(finalY + 36, pageH - 46);
    doc.setDrawColor(26, 43, 76);
    doc.roundedRect(12, sigTopY, 85, 30, 2, 2, 'S');
    doc.roundedRect(pageW - 97, sigTopY, 85, 30, 2, 2, 'S');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(26, 43, 76);
    doc.text('Signature du Délégué Médical', 16, sigTopY + 5.5);
    doc.text('Cachet & Visa Direction / Laboratoire', pageW - 93, sigTopY + 5.5);

    if (profile.signatureBase64) {
      try {
        doc.addImage(profile.signatureBase64, 'PNG', 18, sigTopY + 8, 52, 18);
      } catch (e) {
        // Ignore image format issue
      }
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`${profile.nomComplet || ''}`, 16, sigTopY + 28);
    doc.text('LaboPocket Pro — Document conforme traçabilité terrain', 12, pageH - 6);

    const fileSlug = new Date().toISOString().slice(0, 10);
    const filename = `LaboPocket_Mouvements_${fileSlug}.pdf`;
    if (window.AndroidBridge && typeof window.AndroidBridge.saveBase64File === 'function') {
      const dataUri = doc.output('datauristring');
      const b64 = dataUri.includes(',') ? dataUri.split(',')[1] : '';
      if (b64) {
        window.AndroidBridge.saveBase64File(filename, 'application/pdf', b64);
        return filename;
      }
    }
    doc.save(filename);
    return filename;
  }

  /**
   * Exporte le rapport complet vers un classeur Excel (.xlsx) prêt pour la direction commerciale.
   */
  exportExcel(reportData, profile) {
    if (typeof XLSX === 'undefined') {
      throw new Error('Bibliothèque SheetJS (xlsx) indisponible. Vérifiez votre connexion pour le premier chargement.');
    }

    const headerMeta = [
      ['LABOPOCKET PRO — RAPPORT DES MOUVEMENTS'],
      ['Laboratoire', profile.laboratoireNom || ''],
      ['Délégué', `${profile.nomComplet || ''} (${profile.matricule || ''})`],
      ['Zone géographique', profile.zoneGeographique || ''],
      ['Période', reportData.periodLabel],
      ['Date d\'export', new Date().toLocaleString('fr-FR')],
      [],
      ['Date et Heure', 'Type de mouvement', 'Médicament (DCI + Dosage)', 'Numéro de Lot', 'Quantité', 'Bénéficiaire / Motif', 'Profession', 'Spécialité', 'Lieu d\'exercice complet', 'Commentaire']
    ];

    const detailRows = reportData.rows.map((r) => [
      this.formatDateTime(r.dateHeure),
      this.getMovementTypeLabel(r.typeMouvement),
      r.medicamentNomSnapshot,
      r.numeroLot || '',
      Number(r.quantite) || 0,
      r.praticienNomSnapshot || (r.typeMouvement === 'ENTREE_LABO' ? 'Entrée Labo' : 'Retour / Périmé'),
      r.praticienProfessionSnapshot || '',
      r.praticienSpecialiteSnapshot || '',
      r.praticienLieuExerciceSnapshot || r.laboNom || '',
      r.commentaire || ''
    ]);

    const wsDetail = XLSX.utils.aoa_to_sheet([...headerMeta, ...detailRows]);
    wsDetail['!cols'] = [
      { wch: 18 },
      { wch: 18 },
      { wch: 32 },
      { wch: 14 },
      { wch: 12 },
      { wch: 24 },
      { wch: 14 },
      { wch: 20 },
      { wch: 38 },
      { wch: 28 }
    ];

    const summaryRows = [
      ['SYNTHÈSE STATISTIQUE DE LA PÉRIODE'],
      ['Période', reportData.periodLabel],
      ['Total boîtes remises aux praticiens', reportData.stats.totalBoxes],
      ['Total boîtes entrées en stock', reportData.stats.totalInBoxes],
      ['Total retours / périmés', reportData.stats.totalReturnBoxes],
      ['Praticiens distincts visités', reportData.stats.uniquePractitionersCount],
      ['Nombre total de mouvements', reportData.stats.totalLines],
      [],
      ['Répartition par Médicament', 'Boîtes'],
      ...Object.entries(reportData.stats.byMedication),
      [],
      ['Répartition par Profession / Spécialité', 'Boîtes'],
      ...Object.entries(reportData.stats.byProfession)
    ];

    const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
    wsSummary['!cols'] = [{ wch: 46 }, { wch: 16 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, wsDetail, 'Détail des Remises');
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Synthèse');

    const fileSlug = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `LaboPocket_Rapport_${fileSlug}.xlsx`);
  }
}

window.LaboReports = new LaboReports();
