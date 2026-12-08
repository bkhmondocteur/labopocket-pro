/**
 * LaboPocket Pro — Contrôleur Principal de l'Application (UI/UX & Orchestration)
 */

(function () {
  'use strict';

  const state = {
    currentView: 'dashboard',
    profile: null,
    medications: [],
    practitioners: [],
    movements: [],
    stockFilter: 'all',
    stockSearch: '',
    pracProfessionFilter: 'Tous',
    pracLocationFilter: '',
    pracSearch: '',
    distSelectedPractitionerId: null,
    distCart: [], // [{ medicamentId, quantite }]
    distQuickPracReturn: false,
    activeDetailPractitionerId: null,
    reportPeriodMode: 'daily',
    lastReportData: null
  };

  // ==================== UTILITAIRES ====================

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3600);
  }

  function todayInputValue() {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function formatDateFR(dateStr) {
    if (!dateStr) return '—';
    const d = new Date(`${dateStr}T00:00:00`);
    if (Number.isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString('fr-FR');
  }

  function openModal(id) {
    document.getElementById(id).classList.remove('hidden');
  }

  function closeModal(id) {
    document.getElementById(id).classList.add('hidden');
  }

  // ==================== NAVIGATION & CHARGEMENT DONNÉES ====================

  async function refreshAllData() {
    const [profile, medications, practitioners, movements] = await Promise.all([
      window.LaboDB.getProfile(),
      window.LaboDB.getMedications(),
      window.LaboDB.getPractitioners(),
      window.LaboDB.getMovements()
    ]);
    state.profile = profile;
    state.medications = medications;
    state.practitioners = practitioners;
    state.movements = movements;

    renderHeaderProfile();
    renderDashboard();
    renderStock();
    renderPractitioners();
    renderDistribution();
    populateReportFilterDropdowns();
    renderReports();
  }

  function switchView(viewName) {
    state.currentView = viewName;
    document.querySelectorAll('.view').forEach((el) => el.classList.remove('active'));
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.add('active');

    document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderHeaderProfile() {
    const p = state.profile;
    if (!p) return;
    document.getElementById('header-delegate-subtitle').textContent = `${p.laboratoireNom} • ${p.nomComplet}`;
    document.getElementById('dash-greeting').textContent = `Bonjour, ${p.nomComplet}`;
    document.getElementById('dash-lab-zone').textContent = `${p.laboratoireNom} — Secteur : ${p.zoneGeographique || 'Non défini'}`;
  }

  function updateSyncPill(status) {
    const pill = document.getElementById('btn-sync-status');
    const label = document.getElementById('sync-status-label');
    const badge = document.getElementById('sync-pending-badge');

    pill.classList.remove('online', 'offline', 'syncing');
    if (status.isSyncing) {
      pill.classList.add('syncing');
      label.textContent = 'Sync…';
    } else if (!status.online) {
      pill.classList.add('offline');
      label.textContent = 'Hors-ligne';
    } else if (status.authenticated) {
      pill.classList.add('online');
      label.textContent = 'Cloud Sync';
    } else {
      pill.classList.add('online');
      label.textContent = 'En ligne (Local)';
    }

    if (status.pendingCount > 0) {
      badge.textContent = String(status.pendingCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    renderFirebaseStatusBox(status);
  }

  // ==================== VUE 1 : TABLEAU DE BORD ====================

  function renderDashboard() {
    const totalBoxes = state.medications.reduce((sum, m) => sum + (Number(m.quantiteStockActuel) || 0), 0);

    const todayStr = todayInputValue();
    const todayDeliveries = state.movements.filter(
      (m) => m.typeMouvement === 'REMISE_PRATICIEN' && m.dateHeure && m.dateHeure.slice(0, 10) === todayStr
    );
    const todayBoxes = todayDeliveries.reduce((sum, m) => sum + (Number(m.quantite) || 0), 0);

    const lowStockMeds = [];
    const expiringMeds = [];

    for (const med of state.medications) {
      const st = window.LaboDB.getMedicationStatus(med);
      if (st.isLow || st.isOut) lowStockMeds.push({ med, st });
      if (st.isExpiringSoon || st.isExpired) expiringMeds.push({ med, st });
    }

    document.getElementById('kpi-total-boxes').textContent = totalBoxes;
    document.getElementById('kpi-today-deliveries').textContent = `${todayDeliveries.length} (${todayBoxes} btes)`;
    document.getElementById('kpi-low-stock').textContent = lowStockMeds.length;
    document.getElementById('kpi-expiring-soon').textContent = expiringMeds.length;

    // Liste des alertes actives
    const alertsContainer = document.getElementById('dash-alerts-list');
    const combinedAlerts = [];
    state.medications.forEach((med) => {
      const st = window.LaboDB.getMedicationStatus(med);
      if (st.severity !== 'ok') combinedAlerts.push({ med, st });
    });

    if (combinedAlerts.length === 0) {
      alertsContainer.innerHTML = `<div class="empty-state-mini">Aucune alerte de stock ou de péremption.</div>`;
    } else {
      alertsContainer.innerHTML = combinedAlerts
        .slice(0, 5)
        .map(
          ({ med, st }) => `
          <div class="compact-item">
            <div class="compact-item-main">
              <div class="compact-item-title">${esc(med.nomCommercial)} (${esc(med.dosage)})</div>
              <div class="compact-item-sub">Lot ${esc(med.numeroLot)} • Exp. ${formatDateFR(med.datePeremption)} • Stock : ${med.quantiteStockActuel}</div>
            </div>
            <span class="status-pill pill-${st.severity === 'danger' ? 'danger' : 'warn'}">${esc(st.label)}</span>
          </div>`
        )
        .join('');
    }

    // Derniers mouvements
    const recentContainer = document.getElementById('dash-recent-movements');
    if (state.movements.length === 0) {
      recentContainer.innerHTML = `<div class="empty-state-mini">Aucun mouvement enregistré. Utilisez « Charger Démo » ou enregistrez une remise.</div>`;
    } else {
      recentContainer.innerHTML = state.movements
        .slice(0, 5)
        .map((mov) => {
          const isEntry = mov.typeMouvement === 'ENTREE_LABO';
          const isReturn = mov.typeMouvement === 'PERIME_RETOUR';
          const badgeClass = isEntry ? 'pill-ok' : isReturn ? 'pill-danger' : 'pill-gold';
          const sign = isEntry ? '+' : '-';
          const who = isEntry
            ? 'Approvisionnement Labo'
            : isReturn
            ? 'Retour / Périmé'
            : mov.praticienNomSnapshot || 'Praticien';
          return `
            <div class="compact-item">
              <div class="compact-item-main">
                <div class="compact-item-title">${esc(who)}</div>
                <div class="compact-item-sub">${esc(mov.medicamentNomSnapshot)} • ${window.LaboReports.formatDateTime(mov.dateHeure)}</div>
              </div>
              <span class="status-pill ${badgeClass}">${sign}${mov.quantite} bte(s)</span>
            </div>`;
        })
        .join('');
    }
  }

  // ==================== VUE 2 : STOCK D'ÉCHANTILLONS ====================

  function renderStock() {
    const container = document.getElementById('stock-list-container');
    const q = state.stockSearch.trim().toLowerCase();

    const filtered = state.medications.filter((med) => {
      const st = window.LaboDB.getMedicationStatus(med);
      if (state.stockFilter === 'ok' && st.severity !== 'ok') return false;
      if (state.stockFilter === 'low' && !st.isLow && !st.isOut) return false;
      if (state.stockFilter === 'expiring' && !st.isExpiringSoon && !st.isExpired) return false;
      if (state.stockFilter === 'critical' && !st.isOut && !st.isExpired) return false;

      if (!q) return true;
      const hay = `${med.nomCommercial} ${med.dci} ${med.dosage} ${med.numeroLot} ${med.codeBarre}`.toLowerCase();
      return hay.includes(q);
    });

    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state">Aucun médicament ne correspond à votre recherche ou filtre.</div>`;
      return;
    }

    container.innerHTML = filtered
      .map((med) => {
        const st = window.LaboDB.getMedicationStatus(med);
        const cardCls = st.severity === 'danger' ? 'status-danger' : st.severity === 'warn' ? 'status-warn' : '';
        const pillCls = st.severity === 'danger' ? 'pill-danger' : st.severity === 'warn' ? 'pill-warn' : 'pill-ok';

        return `
        <article class="card stock-card ${cardCls}">
          <div class="card-top-row">
            <div>
              <h3 class="card-title-main">${esc(med.nomCommercial)}</h3>
              <p class="card-sub-main">${esc(med.dci)} • ${esc(med.dosage)} • ${esc(med.formeGalenique)}</p>
            </div>
            <span class="status-pill ${pillCls}">${esc(st.label)}</span>
          </div>

          <div class="meta-tags">
            <span class="meta-tag">Lot : <strong>${esc(med.numeroLot)}</strong></span>
            <span class="meta-tag">Exp : <strong>${formatDateFR(med.datePeremption)}</strong></span>
            ${med.conditionnement ? `<span class="meta-tag">${esc(med.conditionnement)}</span>` : ''}
            ${med.codeBarre ? `<span class="meta-tag">EAN : ${esc(med.codeBarre)}</span>` : ''}
          </div>

          <div class="stock-qty-bar">
            <div>
              <span class="qty-big">${med.quantiteStockActuel}</span>
              <span class="card-sub-main">boîte(s) (seuil ${med.seuilAlerteStock})</span>
            </div>
            <div class="card-actions-row">
              <button type="button" class="btn btn-outline btn-xs" data-med-action="edit" data-med-id="${esc(med.id)}">Éditer</button>
              <button type="button" class="btn btn-navy btn-xs" data-med-action="supply" data-med-id="${esc(med.id)}">+ Entrée</button>
              <button type="button" class="btn btn-gold btn-xs" data-med-action="distribute" data-med-id="${esc(med.id)}" ${med.quantiteStockActuel <= 0 ? 'disabled' : ''}>Remettre</button>
            </div>
          </div>
        </article>`;
      })
      .join('');
  }

  function openMedicationModal(mode = 'add_existing', medId = '') {
    const modeSelect = document.getElementById('med-supply-mode');
    const existingSelect = document.getElementById('med-existing-select');
    const banner = document.getElementById('med-scan-info-banner');

    if (banner) {
      banner.classList.add('hidden');
      banner.innerHTML = '';
    }
    state.pendingAssociateBarcode = '';

    existingSelect.innerHTML = state.medications.length
      ? state.medications
          .map((m) => `<option value="${esc(m.id)}">${esc(m.nomCommercial)} (${esc(m.dosage)}) — Stock : ${m.quantiteStockActuel}</option>`)
          .join('')
      : '<option value="">Aucun produit existant</option>';

    if (mode === 'add_existing' && state.medications.length === 0) {
      mode = 'new_or_edit';
    }

    modeSelect.value = mode;
    if (medId) existingSelect.value = medId;
    document.getElementById('med-id').value = mode === 'new_or_edit' ? medId : '';
    document.getElementById('med-supply-lot').value = '';
    document.getElementById('med-supply-expiry').value = '';
    document.getElementById('med-comment').value = '';
    document.getElementById('med-qty').value = mode === 'new_or_edit' && medId ? 0 : 20;

    syncMedicationModalFields();
    openModal('modal-medication');
  }

  async function applyScannedCodeToEntryModal(parsed) {
    const found = await window.LaboDB.findMedicationByBarcode(parsed.barcode);
    const banner = document.getElementById('med-scan-info-banner');
    const modeSelect = document.getElementById('med-supply-mode');
    const metaDetails = [
      parsed.lot ? `Lot : <strong>${esc(parsed.lot)}</strong>` : '',
      parsed.expiryFormatted ? `Exp : <strong>${esc(parsed.expiryFormatted)}</strong>` : ''
    ]
      .filter(Boolean)
      .join(' • ');

    if (found) {
      state.pendingAssociateBarcode = '';
      modeSelect.value = 'add_existing';
      document.getElementById('med-id').value = '';
      syncMedicationModalFields();
      document.getElementById('med-existing-select').value = found.id;
      if (parsed.lot) document.getElementById('med-supply-lot').value = parsed.lot;
      if (parsed.expiry) document.getElementById('med-supply-expiry').value = parsed.expiry;

      banner.innerHTML = `<strong>Code reconnu :</strong> ${esc(found.nomCommercial)} (${esc(found.dosage)}) — Stock actuel : <strong>${found.quantiteStockActuel}</strong>${
        metaDetails ? `<div style="margin-top:0.25rem;">${metaDetails}</div>` : ''
      }`;
      banner.classList.remove('hidden');

      if (parsed.requiresManualExpiry && !document.getElementById('med-supply-expiry').value) {
        document.getElementById('med-supply-expiry').focus();
      } else {
        document.getElementById('med-qty').focus();
      }
      showToast(`Produit identifié : ${found.nomCommercial}`, 'success');
    } else {
      state.pendingAssociateBarcode = parsed.barcode;
      modeSelect.value = 'new_or_edit';
      document.getElementById('med-id').value = '';
      syncMedicationModalFields();
      document.getElementById('med-barcode').value = parsed.barcode;
      if (parsed.lot) document.getElementById('med-lot').value = parsed.lot;
      if (parsed.expiry) document.getElementById('med-expiry').value = parsed.expiry;

      banner.innerHTML = `
        <div><strong>Nouveau code détecté :</strong> <code>${esc(parsed.barcode)}</code>${metaDetails ? ` (${metaDetails})` : ''}</div>
        <div style="margin-top:0.35rem;display:flex;flex-wrap:wrap;gap:0.45rem;align-items:center;">
          <span>Créez la référence ci-dessous ou</span>
          <button type="button" class="btn btn-navy btn-xs" id="btn-associate-existing-med">Associer à un produit existant</button>
        </div>
      `;
      banner.classList.remove('hidden');

      const assocBtn = document.getElementById('btn-associate-existing-med');
      if (assocBtn) {
        assocBtn.addEventListener('click', () => {
          modeSelect.value = 'add_existing';
          syncMedicationModalFields();
          if (parsed.lot) document.getElementById('med-supply-lot').value = parsed.lot;
          if (parsed.expiry) document.getElementById('med-supply-expiry').value = parsed.expiry;
          banner.innerHTML = `<strong>Association de code :</strong> le code <code>${esc(parsed.barcode)}</code> sera mémorisé sur le médicament sélectionné ci-dessous lors de l'enregistrement.`;
          document.getElementById('med-existing-select').focus();
        });
      }

      document.getElementById('med-nom').focus();
      showToast(`Code ${parsed.barcode} prêt à être enregistré.`, 'info');
    }
  }

  async function applyScannedCodeToExit(parsed) {
    const found = await window.LaboDB.findMedicationByBarcode(parsed.barcode);
    if (!found) {
      showToast(`Code ${parsed.barcode} non trouvé dans le catalogue.`, 'error');
      return false;
    }
    if ((Number(found.quantiteStockActuel) || 0) <= 0) {
      showToast(`${found.nomCommercial} est en rupture (stock : 0).`, 'error');
      return false;
    }
    addMedicationToCart(found.id, 1);
    showToast(`Sélectionné : ${found.nomCommercial} (${found.quantiteStockActuel} disponible(s))`, 'success');
    return true;
  }

  async function openQuickScanChoiceModal(parsed) {
    state.lastQuickScanned = parsed;
    const found = await window.LaboDB.findMedicationByBarcode(parsed.barcode);
    const summaryEl = document.getElementById('quick-scan-summary');
    const typeLabel = parsed.type === 'gs1DataMatrix' ? 'DataMatrix / QR GS1' : parsed.type === 'ean13' ? 'Code-barres EAN' : 'Code / QR';
    const extraInfo = [
      parsed.lot ? `Lot : <strong>${esc(parsed.lot)}</strong>` : '',
      parsed.expiryFormatted ? `Péremption : <strong>${esc(parsed.expiryFormatted)}</strong>` : ''
    ]
      .filter(Boolean)
      .join(' • ');

    summaryEl.innerHTML = `
      <div><strong>${esc(typeLabel)} détecté :</strong> <code>${esc(parsed.barcode)}</code></div>
      ${extraInfo ? `<div style="margin-top:0.25rem;">${extraInfo}</div>` : ''}
      <div style="margin-top:0.35rem;">
        ${
          found
            ? `<strong>Produit :</strong> ${esc(found.nomCommercial)} (${esc(found.dosage)}) — Stock : <strong>${found.quantiteStockActuel}</strong> boîte(s)`
            : `<span style="color:var(--warn);font-weight:600;">Code non encore répertorié dans votre catalogue</span>`
        }
      </div>
    `;
    openModal('modal-quick-scan');
  }

  function syncMedicationModalFields() {
    const mode = document.getElementById('med-supply-mode').value;
    const existingGroup = document.getElementById('med-existing-group');
    const fieldsGroup = document.getElementById('med-fields-group');
    const qtyLabel = document.getElementById('med-qty-label');
    const qtyInput = document.getElementById('med-qty');
    const editId = document.getElementById('med-id').value;

    if (mode === 'add_existing') {
      existingGroup.classList.remove('hidden');
      fieldsGroup.classList.add('hidden');
      qtyLabel.textContent = 'Quantité reçue du laboratoire (boîtes) *';
      qtyInput.min = '1';
      if (Number(qtyInput.value) < 1) qtyInput.value = '20';
    } else if (mode === 'return_expired') {
      existingGroup.classList.remove('hidden');
      fieldsGroup.classList.add('hidden');
      qtyLabel.textContent = 'Quantité retournée / détruite (boîtes) *';
      qtyInput.min = '1';
      if (Number(qtyInput.value) < 1) qtyInput.value = '1';
    } else {
      existingGroup.classList.add('hidden');
      fieldsGroup.classList.remove('hidden');
      const med = editId ? state.medications.find((m) => m.id === editId) : null;
      if (med) {
        document.getElementById('med-nom').value = med.nomCommercial;
        document.getElementById('med-dci').value = med.dci;
        document.getElementById('med-dosage').value = med.dosage;
        document.getElementById('med-forme').value = med.formeGalenique;
        document.getElementById('med-cond').value = med.conditionnement;
        document.getElementById('med-barcode').value = med.codeBarre;
        document.getElementById('med-lot').value = med.numeroLot;
        document.getElementById('med-expiry').value = med.datePeremption;
        document.getElementById('med-threshold').value = med.seuilAlerteStock;
        qtyLabel.textContent = 'Stock actuel (boîtes) *';
        qtyInput.min = '0';
        qtyInput.value = med.quantiteStockActuel;
      } else {
        document.getElementById('form-medication').reset();
        document.getElementById('med-supply-mode').value = 'new_or_edit';
        document.getElementById('med-id').value = '';
        document.getElementById('med-threshold').value = '10';
        qtyLabel.textContent = 'Stock initial reçu (boîtes) *';
        qtyInput.min = '0';
        qtyInput.value = '30';
      }
    }

    // Désactiver la validation HTML cachée sur les champs masqués
    fieldsGroup.querySelectorAll('[data-req="1"], input[required]').forEach((inp) => {
      if (inp.hasAttribute('required')) inp.dataset.req = '1';
      if (mode === 'new_or_edit') {
        if (inp.dataset.req === '1') inp.setAttribute('required', 'required');
      } else {
        inp.removeAttribute('required');
      }
    });
  }

  async function handleSaveMedicationForm(e) {
    e.preventDefault();
    const mode = document.getElementById('med-supply-mode').value;
    const qty = Number(document.getElementById('med-qty').value);
    const comment = document.getElementById('med-comment').value;

    try {
      if (mode === 'add_existing' || mode === 'return_expired') {
        const medId = document.getElementById('med-existing-select').value;
        if (!medId) throw new Error('Veuillez sélectionner un médicament.');

        const scannedLot = document.getElementById('med-supply-lot').value.trim();
        const scannedExpiry = document.getElementById('med-supply-expiry').value;

        // Si un nouveau code-barres vient d'être associé à ce produit existant
        if (state.pendingAssociateBarcode) {
          const existingMed = state.medications.find((m) => m.id === medId);
          if (existingMed) {
            await window.LaboDB.saveMedication({
              ...existingMed,
              codeBarre: state.pendingAssociateBarcode
            });
          }
          state.pendingAssociateBarcode = '';
        }

        await window.LaboDB.recordStockMovement({
          medicamentId: medId,
          typeMouvement: mode === 'add_existing' ? 'ENTREE_LABO' : 'PERIME_RETOUR',
          quantite: qty,
          numeroLot: scannedLot || undefined,
          datePeremption: scannedExpiry || undefined,
          commentaire: comment
        });
        showToast(
          mode === 'add_existing'
            ? `Approvisionnement (+${qty} btes) enregistré dans le stock.`
            : `Sortie retour/périmé (-${qty} btes) enregistrée.`,
          'success'
        );
      } else {
        const editId = document.getElementById('med-id').value;
        const isNew = !editId;
        const saved = await window.LaboDB.saveMedication({
          id: editId || undefined,
          nomCommercial: document.getElementById('med-nom').value,
          dci: document.getElementById('med-dci').value,
          dosage: document.getElementById('med-dosage').value,
          formeGalenique: document.getElementById('med-forme').value,
          conditionnement: document.getElementById('med-cond').value,
          codeBarre: document.getElementById('med-barcode').value,
          numeroLot: document.getElementById('med-lot').value,
          datePeremption: document.getElementById('med-expiry').value,
          seuilAlerteStock: document.getElementById('med-threshold').value,
          quantiteStockActuel: qty
        });

        if (isNew && qty > 0) {
          await window.LaboDB._saveWithSync(window.LABO_STORES.MOVEMENTS, {
            id: window.LaboDB.generateId('mov'),
            typeMouvement: 'ENTREE_LABO',
            dateHeure: new Date().toISOString(),
            medicamentId: saved.id,
            medicamentNomSnapshot: `${saved.nomCommercial} (${saved.dci} ${saved.dosage})`,
            medicamentDciSnapshot: saved.dci,
            medicamentDosageSnapshot: saved.dosage,
            numeroLot: saved.numeroLot,
            quantite: qty,
            praticienId: null,
            praticienNomSnapshot: null,
            praticienProfessionSnapshot: null,
            praticienSpecialiteSnapshot: null,
            praticienLieuExerciceSnapshot: null,
            commentaire: comment || 'Création référence & dotation initiale'
          });
        }
        showToast(isNew ? 'Nouveau médicament ajouté au stock.' : 'Fiche médicament mise à jour.', 'success');
      }

      closeModal('modal-medication');
      await refreshAllData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ==================== VUE 4 : ANNUAIRE DES PRATICIENS ====================

  function extractLocationToken(lieu) {
    if (!lieu) return '';
    const parts = lieu.split('—');
    if (parts.length > 1) return parts[parts.length - 1].trim();
    const commaParts = lieu.split(',');
    return commaParts[commaParts.length - 1].trim();
  }

  function renderPractitioners() {
    const locationSelect = document.getElementById('practitioner-location-filter');
    const prevLocation = state.pracLocationFilter;
    const locations = [...new Set(state.practitioners.map((p) => extractLocationToken(p.lieuExercice)).filter(Boolean))].sort();

    locationSelect.innerHTML =
      `<option value="">Tous les lieux / villes</option>` +
      locations.map((loc) => `<option value="${esc(loc)}">${esc(loc)}</option>`).join('');
    locationSelect.value = prevLocation;

    const container = document.getElementById('practitioners-list-container');
    const q = state.pracSearch.trim().toLowerCase();

    const filtered = state.practitioners.filter((p) => {
      if (state.pracProfessionFilter !== 'Tous' && p.profession !== state.pracProfessionFilter) return false;
      if (state.pracLocationFilter && !p.lieuExercice.toLowerCase().includes(state.pracLocationFilter.toLowerCase())) {
        return false;
      }
      if (!q) return true;
      const hay = `${p.titre} ${p.nomComplet} ${p.profession} ${p.specialite} ${p.lieuExercice}`.toLowerCase();
      return hay.includes(q);
    });

    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state">Aucun praticien trouvé. Ajoutez un praticien ou modifiez vos filtres.</div>`;
      return;
    }

    container.innerHTML = filtered
      .map((p) => {
        const deliveries = state.movements.filter((m) => m.typeMouvement === 'REMISE_PRATICIEN' && m.praticienId === p.id);
        const totalBoxes = deliveries.reduce((s, m) => s + (Number(m.quantite) || 0), 0);

        return `
        <article class="card practitioner-card">
          <div class="card-top-row">
            <div>
              <h3 class="card-title-main">${esc(p.titre)} ${esc(p.nomComplet)}</h3>
              <p class="card-sub-main">${esc(p.profession)} • ${esc(p.specialite)}</p>
            </div>
            <span class="status-pill pill-navy">${esc(p.profession)}</span>
          </div>

          <div class="meta-tags">
            <span class="meta-tag">${esc(p.lieuExercice)}</span>
            ${p.telephone ? `<span class="meta-tag">${esc(p.telephone)}</span>` : ''}
          </div>

          <div class="stock-qty-bar">
            <span class="card-sub-main"><strong>${totalBoxes}</strong> boîte(s) reçue(s) (${deliveries.length} remise(s))</span>
            <div class="card-actions-row">
              <button type="button" class="btn btn-outline btn-xs" data-prac-action="detail" data-prac-id="${esc(p.id)}">Historique</button>
              <button type="button" class="btn btn-gold btn-xs" data-prac-action="distribute" data-prac-id="${esc(p.id)}">+ Remise</button>
            </div>
          </div>
        </article>`;
      })
      .join('');
  }

  function openPractitionerModal(pracId = '', returnToDistribution = false) {
    state.distQuickPracReturn = returnToDistribution;
    const form = document.getElementById('form-practitioner');
    form.reset();
    document.getElementById('prac-id').value = pracId;

    if (pracId) {
      const p = state.practitioners.find((x) => x.id === pracId);
      if (p) {
        document.getElementById('modal-prac-title').textContent = 'Modifier Praticien';
        document.getElementById('prac-titre').value = p.titre;
        document.getElementById('prac-nom').value = p.nomComplet;
        document.getElementById('prac-profession').value = p.profession;
        document.getElementById('prac-specialite').value = p.specialite;
        document.getElementById('prac-lieu').value = p.lieuExercice;
        document.getElementById('prac-tel').value = p.telephone;
        document.getElementById('prac-notes').value = p.notes;
      }
    } else {
      document.getElementById('modal-prac-title').textContent = 'Nouveau Praticien';
    }

    openModal('modal-practitioner');
  }

  async function handleSavePractitionerForm(e) {
    e.preventDefault();
    try {
      const editId = document.getElementById('prac-id').value;
      const saved = await window.LaboDB.savePractitioner({
        id: editId || undefined,
        titre: document.getElementById('prac-titre').value,
        nomComplet: document.getElementById('prac-nom').value,
        profession: document.getElementById('prac-profession').value,
        specialite: document.getElementById('prac-specialite').value,
        lieuExercice: document.getElementById('prac-lieu').value,
        telephone: document.getElementById('prac-tel').value,
        notes: document.getElementById('prac-notes').value
      });

      closeModal('modal-practitioner');
      showToast(editId ? 'Fiche praticien mise à jour.' : 'Nouveau praticien ajouté.', 'success');

      if (state.distQuickPracReturn) {
        state.distSelectedPractitionerId = saved.id;
        state.distQuickPracReturn = false;
      }

      await refreshAllData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function openPractitionerDetail(pracId) {
    const p = state.practitioners.find((x) => x.id === pracId);
    if (!p) return;
    state.activeDetailPractitionerId = pracId;

    const deliveries = state.movements.filter((m) => m.typeMouvement === 'REMISE_PRATICIEN' && m.praticienId === pracId);
    const cumulativeByMed = {};
    let totalBoxes = 0;

    for (const d of deliveries) {
      const qty = Number(d.quantite) || 0;
      totalBoxes += qty;
      cumulativeByMed[d.medicamentNomSnapshot] = (cumulativeByMed[d.medicamentNomSnapshot] || 0) + qty;
    }

    document.getElementById('modal-prac-detail-title').textContent = `${p.titre} ${p.nomComplet}`;

    const body = document.getElementById('practitioner-detail-body');
    body.innerHTML = `
      <div class="info-box">
        <div><strong>${esc(p.profession)} — ${esc(p.specialite)}</strong></div>
        <div>Lieu d'exercice : ${esc(p.lieuExercice)}</div>
        ${p.telephone ? `<div>Téléphone : ${esc(p.telephone)}</div>` : ''}
        ${p.notes ? `<div>Notes : ${esc(p.notes)}</div>` : ''}
      </div>

      <div>
        <h4 style="margin:0 0 0.45rem;color:var(--navy);">Quantités cumulées remises (${totalBoxes} boîte(s) au total)</h4>
        ${
          Object.keys(cumulativeByMed).length
            ? `<div class="breakdown-list">
                ${Object.entries(cumulativeByMed)
                  .map(
                    ([medName, qty]) =>
                      `<div class="breakdown-row"><span>${esc(medName)}</span><strong>${qty} boîte(s)</strong></div>`
                  )
                  .join('')}
              </div>`
            : `<div class="empty-state-mini">Aucun échantillon remis à ce praticien pour le moment.</div>`
        }
      </div>

      <div>
        <h4 style="margin:0 0 0.45rem;color:var(--navy);">Historique chronologique complet</h4>
        ${
          deliveries.length
            ? `<div class="compact-list">
                ${deliveries
                  .map(
                    (d) => `
                  <div class="compact-item">
                    <div class="compact-item-main">
                      <div class="compact-item-title">${esc(d.medicamentNomSnapshot)} (Lot ${esc(d.numeroLot)})</div>
                      <div class="compact-item-sub">${window.LaboReports.formatDateTime(d.dateHeure)}${
                      d.commentaire ? ` • ${esc(d.commentaire)}` : ''
                    }</div>
                    </div>
                    <span class="status-pill pill-gold">${d.quantite} bte(s)</span>
                  </div>`
                  )
                  .join('')}
              </div>`
            : `<div class="empty-state-mini">Historique vide.</div>`
        }
      </div>
    `;

    openModal('modal-practitioner-detail');
  }

  // ==================== VUE 3 : DISTRIBUTION / REMISE ====================

  function renderDistribution() {
    renderDistPractitionerPicker();
    renderDistMedPicker();
    renderDistCart();
  }

  function renderDistPractitionerPicker() {
    const selectedBox = document.getElementById('dist-selected-practitioner');
    const suggestionsBox = document.getElementById('dist-practitioner-suggestions');
    const searchVal = document.getElementById('dist-practitioner-search').value.trim().toLowerCase();

    const selected = state.practitioners.find((p) => p.id === state.distSelectedPractitionerId);
    if (selected) {
      selectedBox.classList.remove('hidden');
      selectedBox.innerHTML = `
        <div>
          <strong>${esc(selected.titre)} ${esc(selected.nomComplet)}</strong>
          <div class="compact-item-sub">${esc(selected.profession)} (${esc(selected.specialite)}) • ${esc(selected.lieuExercice)}</div>
        </div>
        <button type="button" class="btn btn-outline btn-xs" id="btn-dist-clear-prac">Changer</button>
      `;
      document.getElementById('btn-dist-clear-prac').addEventListener('click', () => {
        state.distSelectedPractitionerId = null;
        renderDistPractitionerPicker();
      });
      suggestionsBox.innerHTML = '';
      return;
    }

    selectedBox.classList.add('hidden');
    const matches = state.practitioners.filter((p) => {
      if (!searchVal) return true;
      const hay = `${p.titre} ${p.nomComplet} ${p.profession} ${p.specialite} ${p.lieuExercice}`.toLowerCase();
      return hay.includes(searchVal);
    });

    if (matches.length === 0) {
      suggestionsBox.innerHTML = `<div class="empty-state-mini">Aucun praticien trouvé. Cliquez sur « + Nouveau Praticien ».</div>`;
      return;
    }

    suggestionsBox.innerHTML = matches
      .slice(0, 8)
      .map(
        (p) => `
      <button type="button" class="suggestion-item" data-pick-prac="${esc(p.id)}">
        <div>
          <strong>${esc(p.titre)} ${esc(p.nomComplet)}</strong>
          <div class="compact-item-sub">${esc(p.profession)} • ${esc(p.specialite)} — ${esc(p.lieuExercice)}</div>
        </div>
        <span class="status-pill pill-navy">Choisir</span>
      </button>`
      )
      .join('');
  }

  function renderDistMedPicker() {
    const suggestionsBox = document.getElementById('dist-med-suggestions');
    const searchVal = document.getElementById('dist-med-search').value.trim().toLowerCase();

    const matches = state.medications.filter((m) => {
      if (!searchVal) return true;
      const hay = `${m.nomCommercial} ${m.dci} ${m.dosage} ${m.numeroLot} ${m.codeBarre}`.toLowerCase();
      return hay.includes(searchVal);
    });

    if (matches.length === 0) {
      suggestionsBox.innerHTML = `<div class="empty-state-mini">Aucun médicament correspondant.</div>`;
      return;
    }

    suggestionsBox.innerHTML = matches
      .slice(0, 8)
      .map((m) => {
        const disabled = Number(m.quantiteStockActuel) <= 0;
        return `
        <button type="button" class="suggestion-item" data-add-cart="${esc(m.id)}" ${disabled ? 'disabled' : ''}>
          <div>
            <strong>${esc(m.nomCommercial)} (${esc(m.dosage)})</strong>
            <div class="compact-item-sub">${esc(m.dci)} • Lot ${esc(m.numeroLot)} • Dispo : ${m.quantiteStockActuel} bte(s)</div>
          </div>
          <span class="status-pill ${disabled ? 'pill-danger' : 'pill-gold'}">${disabled ? 'Rupture' : '+ Ajouter'}</span>
        </button>`;
      })
      .join('');
  }

  function addMedicationToCart(medId, qtyToAdd = 1) {
    const med = state.medications.find((m) => m.id === medId);
    if (!med) return;
    const stock = Number(med.quantiteStockActuel) || 0;
    if (stock <= 0) {
      showToast(`Rupture de stock sur ${med.nomCommercial}.`, 'error');
      return;
    }

    const existing = state.distCart.find((item) => item.medicamentId === medId);
    if (existing) {
      if (existing.quantite + qtyToAdd > stock) {
        showToast(`Quantité maximale disponible atteinte pour ${med.nomCommercial} (${stock} btes).`, 'warn');
        return;
      }
      existing.quantite += qtyToAdd;
    } else {
      state.distCart.push({ medicamentId: medId, quantite: Math.min(qtyToAdd, stock) });
    }
    renderDistCart();
  }

  function renderDistCart() {
    const container = document.getElementById('dist-cart-items');
    document.getElementById('dist-cart-count').textContent = state.distCart.length;

    if (state.distCart.length === 0) {
      container.innerHTML = `<div class="empty-state-mini">Sélectionnez un ou plusieurs médicaments ci-dessus pour composer la remise.</div>`;
      document.getElementById('dist-total-boxes').textContent = '0 boîte(s)';
      return;
    }

    let totalBoxes = 0;
    container.innerHTML = state.distCart
      .map((item) => {
        const med = state.medications.find((m) => m.id === item.medicamentId);
        if (!med) return '';
        totalBoxes += Number(item.quantite) || 0;
        const maxStock = Number(med.quantiteStockActuel) || 0;

        return `
        <div class="cart-row">
          <div>
            <strong>${esc(med.nomCommercial)} (${esc(med.dosage)})</strong>
            <div class="compact-item-sub">Lot ${esc(med.numeroLot)} • Stock disponible : <strong>${maxStock}</strong></div>
          </div>
          <div class="cart-qty-controls">
            <button type="button" class="qty-step-btn" data-cart-dec="${esc(med.id)}" aria-label="Diminuer">-</button>
            <input type="number" class="qty-input-inline" min="1" max="${maxStock}" value="${item.quantite}" data-cart-input="${esc(med.id)}" />
            <button type="button" class="qty-step-btn" data-cart-inc="${esc(med.id)}" aria-label="Augmenter">+</button>
            <button type="button" class="btn btn-danger-outline btn-xs" data-cart-remove="${esc(med.id)}">Retirer</button>
          </div>
        </div>`;
      })
      .join('');

    document.getElementById('dist-total-boxes').textContent = `${totalBoxes} boîte(s)`;
  }

  async function handleValidateDistribution() {
    if (!state.distSelectedPractitionerId) {
      showToast('Veuillez sélectionner un praticien bénéficiaire.', 'warn');
      return;
    }
    if (state.distCart.length === 0) {
      showToast('Ajoutez au moins un médicament dans le panier de remise.', 'warn');
      return;
    }

    const commentaire = document.getElementById('dist-comment').value;
    try {
      const created = await window.LaboDB.recordDistribution({
        praticienId: state.distSelectedPractitionerId,
        items: state.distCart,
        commentaire
      });
      state.distCart = [];
      state.distSelectedPractitionerId = null;
      document.getElementById('dist-comment').value = '';
      document.getElementById('dist-practitioner-search').value = '';
      document.getElementById('dist-med-search').value = '';
      showToast(`Remise validée (${created.length} produit(s) enregistré(s) et stock décrémenté).`, 'success');
      await refreshAllData();
      switchView('dashboard');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ==================== VUE 5 : RAPPORTS & EXPORTS ====================

  function initReportControls() {
    const now = new Date();
    const currentYear = now.getFullYear();
    const { week } = window.LaboReports.getISOWeekInfo(now);

    document.getElementById('report-date-daily').value = todayInputValue();

    const years = [currentYear - 2, currentYear - 1, currentYear, currentYear + 1];
    ['report-week-year', 'report-month-year', 'report-year-select'].forEach((id) => {
      const sel = document.getElementById(id);
      sel.innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join('');
      sel.value = String(currentYear);
    });

    const weekSel = document.getElementById('report-week-select');
    weekSel.innerHTML = Array.from({ length: 52 }, (_, i) => {
      const w = i + 1;
      return `<option value="${w}">Semaine S${String(w).padStart(2, '0')}</option>`;
    }).join('');
    weekSel.value = String(Math.min(52, week));

    document.getElementById('report-month-select').value = String(now.getMonth());

    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    document.getElementById('report-date-start').value = startMonth.toISOString().slice(0, 10);
    document.getElementById('report-date-end').value = todayInputValue();
  }

  function populateReportFilterDropdowns() {
    const medSel = document.getElementById('report-filter-med');
    const prevMed = medSel.value;
    medSel.innerHTML =
      `<option value="">Tous les médicaments</option>` +
      state.medications.map((m) => `<option value="${esc(m.id)}">${esc(m.nomCommercial)} (${esc(m.dosage)})</option>`).join('');
    medSel.value = prevMed;

    const pracSel = document.getElementById('report-filter-practitioner');
    const prevPrac = pracSel.value;
    pracSel.innerHTML =
      `<option value="">Tous les praticiens</option>` +
      state.practitioners.map((p) => `<option value="${esc(p.id)}">${esc(p.titre)} ${esc(p.nomComplet)}</option>`).join('');
    pracSel.value = prevPrac;
  }

  function readReportFilters() {
    return {
      periodMode: state.reportPeriodMode,
      dailyDate: document.getElementById('report-date-daily').value,
      weekYear: document.getElementById('report-week-year').value,
      weekNum: document.getElementById('report-week-select').value,
      monthIndex: document.getElementById('report-month-select').value,
      monthYear: document.getElementById('report-month-year').value,
      yearValue: document.getElementById('report-year-select').value,
      customStart: document.getElementById('report-date-start').value,
      customEnd: document.getElementById('report-date-end').value,
      medicamentId: document.getElementById('report-filter-med').value,
      profession: document.getElementById('report-filter-prof').value,
      praticienId: document.getElementById('report-filter-practitioner').value
    };
  }

  function renderReports() {
    const filters = readReportFilters();
    const reportData = window.LaboReports.buildReportData(state.movements, filters);
    state.lastReportData = reportData;

    document.getElementById('report-period-label').textContent = reportData.periodLabel;
    document.getElementById('report-rows-count').textContent = reportData.rows.length;

    const tbody = document.getElementById('report-table-body');
    if (reportData.rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:1.5rem;">Aucune remise d'échantillon enregistrée sur cette période avec les filtres sélectionnés.</td></tr>`;
    } else {
      tbody.innerHTML = reportData.rows
        .map(
          (r) => `
        <tr>
          <td>${esc(window.LaboReports.formatDateTime(r.dateHeure))}</td>
          <td><strong>${esc(r.medicamentNomSnapshot)}</strong><br><span class="compact-item-sub">Lot : ${esc(r.numeroLot || 'N/A')}</span></td>
          <td class="num-col">${r.quantite}</td>
          <td><strong>${esc(r.praticienNomSnapshot)}</strong></td>
          <td>${esc(r.praticienProfessionSnapshot)}<br><span class="compact-item-sub">${esc(r.praticienSpecialiteSnapshot || '')}</span></td>
          <td>${esc(r.praticienLieuExerciceSnapshot)}</td>
        </tr>`
        )
        .join('');
    }

    document.getElementById('stat-total-boxes').textContent = reportData.stats.totalBoxes;
    document.getElementById('stat-unique-practitioners').textContent = reportData.stats.uniquePractitionersCount;
    document.getElementById('stat-total-visits').textContent = reportData.stats.totalLines;

    const byProfEl = document.getElementById('stat-by-profession');
    const profEntries = Object.entries(reportData.stats.byProfession);
    byProfEl.innerHTML = profEntries.length
      ? profEntries.map(([k, v]) => `<div class="breakdown-row"><span>${esc(k)}</span><strong>${v} bte(s)</strong></div>`).join('')
      : '<span class="compact-item-sub">Aucune donnée sur la période.</span>';

    const byMedEl = document.getElementById('stat-by-medication');
    const medEntries = Object.entries(reportData.stats.byMedication);
    byMedEl.innerHTML = medEntries.length
      ? medEntries.map(([k, v]) => `<div class="breakdown-row"><span>${esc(k)}</span><strong>${v} bte(s)</strong></div>`).join('')
      : '<span class="compact-item-sub">Aucune donnée sur la période.</span>';
  }

  // ==================== PROFIL, SIGNATURE & CLOUD FIREBASE ====================

  function initSignaturePad() {
    const canvas = document.getElementById('signature-pad');
    const ctx = canvas.getContext('2d');
    ctx.strokeStyle = '#1A2B4C';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';

    let drawing = false;

    const getPos = (evt) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      return {
        x: (evt.clientX - rect.left) * scaleX,
        y: (evt.clientY - rect.top) * scaleY
      };
    };

    canvas.addEventListener('pointerdown', (e) => {
      drawing = true;
      canvas.setPointerCapture(e.pointerId);
      const pos = getPos(e);
      ctx.beginPath();
      ctx.moveTo(pos.x, pos.y);
      canvas.dataset.dirty = '1';
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const pos = getPos(e);
      ctx.lineTo(pos.x, pos.y);
      ctx.stroke();
    });

    canvas.addEventListener('pointerup', () => {
      drawing = false;
    });
  }

  function loadSignatureToCanvas(dataUrl) {
    const canvas = document.getElementById('signature-pad');
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.dataset.dirty = '0';
    if (!dataUrl) return;
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    img.src = dataUrl;
  }

  async function openProfileModal(tabName = 'delegate') {
    const p = await window.LaboDB.getProfile();
    document.getElementById('prof-nom').value = p.nomComplet || '';
    document.getElementById('prof-matricule').value = p.matricule || '';
    document.getElementById('prof-labo').value = p.laboratoireNom || '';
    document.getElementById('prof-zone').value = p.zoneGeographique || '';
    document.getElementById('prof-tel').value = p.telephone || '';
    document.getElementById('prof-email').value = p.email || '';
    loadSignatureToCanvas(p.signatureBase64 || '');

    const cfgMeta = await window.LaboDB.getById(window.LABO_STORES.META, 'firebase_config');
    if (cfgMeta) {
      document.getElementById('fb-config-json').value = JSON.stringify(cfgMeta.value, null, 2);
      document.getElementById('fb-lab-id').value = cfgMeta.laboratoireId || '';
    }

    switchProfileTab(tabName);
    renderFirebaseStatusBox(await window.LaboDB.getSyncStatus());
    openModal('modal-profile');
  }

  function switchProfileTab(tabName) {
    document.querySelectorAll('[data-profile-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.profileTab === tabName);
    });
    document.querySelectorAll('.profile-tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.panel !== tabName);
    });
  }

  function renderFirebaseStatusBox(status) {
    const box = document.getElementById('firebase-auth-status-box');
    if (!box || !status) return;
    if (status.authenticated) {
      box.innerHTML = `<strong>Connecté au Cloud Firebase :</strong> ${esc(status.userEmail)}<br>
        <code>laboratoireId</code> : ${esc(status.laboratoireId)} • <code>delegueId</code> : ${esc(status.delegueId)} • En attente : ${status.pendingCount}`;
    } else if (status.cloudConfigured) {
      box.innerHTML = `<strong>Firebase initialisé</strong> — Non authentifié. Connectez-vous pour synchroniser (${status.pendingCount} élément(s) en attente).`;
    } else {
      box.innerHTML = `<strong>Mode local IndexedDB actif</strong> — Configurez votre projet Firebase ci-dessous pour activer la synchronisation Cloud Firestore.`;
    }
  }

  // ==================== GESTION DES ÉVÉNEMENTS ====================

  function bindEvents() {
    // Navigation basse & liens internes
    document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    document.getElementById('btn-go-home').addEventListener('click', () => switchView('dashboard'));

    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', () => {
        const targetView = el.dataset.nav;
        const filter = el.dataset.filter;
        if (targetView === 'stock' && filter) {
          state.stockFilter = filter;
          document.querySelectorAll('#stock-filter-chips .chip').forEach((c) => {
            c.classList.toggle('active', c.dataset.stockFilter === filter);
          });
          renderStock();
        }
        switchView(targetView);
      });
    });

    // Actions rapides Dashboard
    document.getElementById('qa-new-distribution').addEventListener('click', () => switchView('distribution'));
    document.getElementById('qa-new-supply').addEventListener('click', () => openMedicationModal('add_existing'));
    document.getElementById('qa-quick-scan').addEventListener('click', () => {
      window.LaboScanner.open((parsed) => openQuickScanChoiceModal(parsed), 'Scanner Entrée / Sortie');
    });
    document.getElementById('qa-new-practitioner').addEventListener('click', () => openPractitionerModal('', false));
    document.getElementById('btn-load-demo-banner').addEventListener('click', async () => {
      await window.LaboDB.seedDemoData();
      await refreshAllData();
      showToast('Jeu de données de démonstration chargé avec succès !', 'success');
    });

    // Sync pill & Profil
    document.getElementById('btn-sync-status').addEventListener('click', async () => {
      const st = await window.LaboDB.getSyncStatus();
      if (st.authenticated && st.online) {
        const res = await window.LaboDB.flushSyncQueue();
        showToast(res.synced > 0 ? `${res.synced} élément(s) synchronisé(s) vers Firestore.` : 'Base locale déjà synchronisée.', 'success');
      } else {
        openProfileModal('cloud');
      }
    });
    document.getElementById('btn-open-profile').addEventListener('click', () => openProfileModal('delegate'));

    // Fermeture modales génériques
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    // Stock
    document.getElementById('btn-add-supply').addEventListener('click', () => openMedicationModal('add_existing'));
    document.getElementById('stock-search-input').addEventListener('input', (e) => {
      state.stockSearch = e.target.value;
      renderStock();
    });
    document.getElementById('stock-filter-chips').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-stock-filter]');
      if (!chip) return;
      state.stockFilter = chip.dataset.stockFilter;
      document.querySelectorAll('#stock-filter-chips .chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      renderStock();
    });
    document.getElementById('stock-list-container').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-med-action]');
      if (!btn) return;
      const action = btn.dataset.medAction;
      const medId = btn.dataset.medId;
      if (action === 'edit') openMedicationModal('new_or_edit', medId);
      if (action === 'supply') openMedicationModal('add_existing', medId);
      if (action === 'distribute') {
        addMedicationToCart(medId, 1);
        switchView('distribution');
      }
    });

    document.getElementById('med-supply-mode').addEventListener('change', syncMedicationModalFields);
    document.getElementById('form-medication').addEventListener('submit', handleSaveMedicationForm);

    // Scanner Stock, Formulaire Médicament et Distribution
    document.getElementById('btn-scan-stock').addEventListener('click', () => {
      window.LaboScanner.open(async (parsed) => {
        document.getElementById('stock-search-input').value = parsed.barcode;
        state.stockSearch = parsed.barcode;
        renderStock();
        const found = await window.LaboDB.findMedicationByBarcode(parsed.barcode);
        showToast(
          found ? `Produit identifié : ${found.nomCommercial}` : `Code scanné : ${parsed.barcode} (non trouvé dans le stock)`,
          found ? 'success' : 'warn'
        );
      });
    });

    document.getElementById('btn-scan-med-entry').addEventListener('click', () => {
      window.LaboScanner.open((parsed) => applyScannedCodeToEntryModal(parsed), 'Scanner pour Entrée en Stock');
    });

    document.getElementById('btn-scan-med-form').addEventListener('click', () => {
      window.LaboScanner.open((parsed) => {
        document.getElementById('med-barcode').value = parsed.barcode;
        if (parsed.lot) document.getElementById('med-lot').value = parsed.lot;
        if (parsed.expiry) document.getElementById('med-expiry').value = parsed.expiry;
        showToast(`Code-barres capturé : ${parsed.barcode}`, 'success');
      }, 'Scanner la boîte');
    });

    document.getElementById('btn-scan-dist').addEventListener('click', () => {
      window.LaboScanner.open((parsed) => applyScannedCodeToExit(parsed), 'Scanner pour Sortie / Remise');
    });

    document.getElementById('btn-qs-entry').addEventListener('click', async () => {
      const parsed = state.lastQuickScanned;
      closeModal('modal-quick-scan');
      if (!parsed) return;
      openMedicationModal('add_existing');
      await applyScannedCodeToEntryModal(parsed);
    });

    document.getElementById('btn-qs-exit').addEventListener('click', async () => {
      const parsed = state.lastQuickScanned;
      closeModal('modal-quick-scan');
      if (!parsed) return;
      switchView('distribution');
      await applyScannedCodeToExit(parsed);
    });

    document.getElementById('btn-scanner-torch').addEventListener('click', async () => {
      const ok = await window.LaboScanner.toggleTorch();
      if (!ok) showToast('Torche non supportée par cet appareil / navigateur.', 'info');
    });

    document.getElementById('btn-scanner-switch').addEventListener('click', async () => {
      const ok = await window.LaboScanner.switchCamera();
      if (!ok) showToast('Une seule caméra détectée sur cet appareil.', 'info');
    });

    document.getElementById('btn-close-scanner').addEventListener('click', () => window.LaboScanner.close());
    document.getElementById('btn-manual-barcode-submit').addEventListener('click', () => {
      window.LaboScanner.submitManual(document.getElementById('manual-barcode-input').value);
    });
    document.getElementById('manual-barcode-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        window.LaboScanner.submitManual(e.target.value);
      }
    });

    // Écouteur global douchette USB (même procédure que DocPocket Medocs)
    window.LaboScanner.startHardwareListening();
    window.LaboScanner.onHardwareScan(async (parsed) => {
      const medModalOpen = !document.getElementById('modal-medication').classList.contains('hidden');
      if (medModalOpen) {
        await applyScannedCodeToEntryModal(parsed);
        return;
      }
      if (state.currentView === 'distribution') {
        await applyScannedCodeToExit(parsed);
        return;
      }
      await openQuickScanChoiceModal(parsed);
    });

    // Praticiens
    document.getElementById('btn-add-practitioner').addEventListener('click', () => openPractitionerModal('', false));
    document.getElementById('practitioner-search-input').addEventListener('input', (e) => {
      state.pracSearch = e.target.value;
      renderPractitioners();
    });
    document.getElementById('practitioner-profession-chips').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-prof-filter]');
      if (!chip) return;
      state.pracProfessionFilter = chip.dataset.profFilter;
      document.querySelectorAll('#practitioner-profession-chips .chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      renderPractitioners();
    });
    document.getElementById('practitioner-location-filter').addEventListener('change', (e) => {
      state.pracLocationFilter = e.target.value;
      renderPractitioners();
    });
    document.getElementById('practitioners-list-container').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-prac-action]');
      if (!btn) return;
      const action = btn.dataset.pracAction;
      const pracId = btn.dataset.pracId;
      if (action === 'detail') openPractitionerDetail(pracId);
      if (action === 'distribute') {
        state.distSelectedPractitionerId = pracId;
        renderDistPractitionerPicker();
        switchView('distribution');
      }
    });

    document.getElementById('btn-edit-from-detail').addEventListener('click', () => {
      closeModal('modal-practitioner-detail');
      openPractitionerModal(state.activeDetailPractitionerId, false);
    });
    document.getElementById('btn-distribute-to-prac').addEventListener('click', () => {
      closeModal('modal-practitioner-detail');
      state.distSelectedPractitionerId = state.activeDetailPractitionerId;
      renderDistPractitionerPicker();
      switchView('distribution');
    });
    document.getElementById('form-practitioner').addEventListener('submit', handleSavePractitionerForm);

    // Distribution
    document.getElementById('btn-dist-quick-practitioner').addEventListener('click', () => openPractitionerModal('', true));
    document.getElementById('dist-practitioner-search').addEventListener('input', renderDistPractitionerPicker);
    document.getElementById('dist-med-search').addEventListener('input', renderDistMedPicker);

    document.getElementById('dist-practitioner-suggestions').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-prac]');
      if (!btn) return;
      state.distSelectedPractitionerId = btn.dataset.pickPrac;
      renderDistPractitionerPicker();
    });

    document.getElementById('dist-med-suggestions').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-add-cart]');
      if (!btn) return;
      addMedicationToCart(btn.dataset.addCart, 1);
    });

    document.getElementById('dist-cart-items').addEventListener('click', (e) => {
      const decBtn = e.target.closest('[data-cart-dec]');
      const incBtn = e.target.closest('[data-cart-inc]');
      const remBtn = e.target.closest('[data-cart-remove]');

      if (decBtn) {
        const item = state.distCart.find((x) => x.medicamentId === decBtn.dataset.cartDec);
        if (item && item.quantite > 1) {
          item.quantite -= 1;
          renderDistCart();
        }
      } else if (incBtn) {
        addMedicationToCart(incBtn.dataset.cartInc, 1);
      } else if (remBtn) {
        state.distCart = state.distCart.filter((x) => x.medicamentId !== remBtn.dataset.cartRemove);
        renderDistCart();
      }
    });

    document.getElementById('dist-cart-items').addEventListener('change', (e) => {
      const input = e.target.closest('[data-cart-input]');
      if (!input) return;
      const medId = input.dataset.cartInput;
      const med = state.medications.find((m) => m.id === medId);
      const item = state.distCart.find((x) => x.medicamentId === medId);
      if (!med || !item) return;

      let val = Math.floor(Number(input.value));
      const maxStock = Number(med.quantiteStockActuel) || 0;
      if (!Number.isFinite(val) || val < 1) val = 1;
      if (val > maxStock) {
        val = maxStock;
        showToast(`Stock maximal disponible pour ${med.nomCommercial} : ${maxStock} boîte(s).`, 'warn');
      }
      item.quantite = val;
      renderDistCart();
    });

    document.getElementById('btn-validate-distribution').addEventListener('click', handleValidateDistribution);

    // Rapports
    document.getElementById('report-period-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-period]');
      if (!tab) return;
      state.reportPeriodMode = tab.dataset.period;
      document.querySelectorAll('#report-period-tabs .period-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');

      ['daily', 'weekly', 'monthly', 'yearly', 'custom'].forEach((p) => {
        document.getElementById(`period-ctrl-${p}`).classList.toggle('hidden', p !== state.reportPeriodMode);
      });
      renderReports();
    });

    [
      'report-date-daily',
      'report-week-year',
      'report-week-select',
      'report-month-select',
      'report-month-year',
      'report-year-select',
      'report-date-start',
      'report-date-end',
      'report-filter-med',
      'report-filter-prof',
      'report-filter-practitioner'
    ].forEach((id) => {
      document.getElementById(id).addEventListener('change', renderReports);
    });

    document.getElementById('btn-export-pdf').addEventListener('click', async () => {
      try {
        await window.LaboReports.exportPDF(state.lastReportData, state.profile);
        showToast('Rapport PDF officiel généré et téléchargé.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('btn-export-excel').addEventListener('click', () => {
      try {
        window.LaboReports.exportExcel(state.lastReportData, state.profile);
        showToast('Export Excel (.xlsx) téléchargé.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Onglets Profil / Signature / Cloud / Démo
    document.querySelectorAll('[data-profile-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchProfileTab(btn.dataset.profileTab));
    });

    document.getElementById('btn-clear-signature').addEventListener('click', () => {
      const canvas = document.getElementById('signature-pad');
      canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
      canvas.dataset.dirty = 'cleared';
    });

    document.getElementById('form-profile').addEventListener('submit', async (e) => {
      e.preventDefault();
      const canvas = document.getElementById('signature-pad');
      let signatureBase64 = state.profile?.signatureBase64 || '';
      if (canvas.dataset.dirty === '1') {
        signatureBase64 = canvas.toDataURL('image/png');
      } else if (canvas.dataset.dirty === 'cleared') {
        signatureBase64 = '';
      }

      await window.LaboDB.saveProfile({
        nomComplet: document.getElementById('prof-nom').value,
        matricule: document.getElementById('prof-matricule').value,
        laboratoireNom: document.getElementById('prof-labo').value,
        zoneGeographique: document.getElementById('prof-zone').value,
        telephone: document.getElementById('prof-tel').value,
        email: document.getElementById('prof-email').value,
        signatureBase64
      });
      await refreshAllData();
      closeModal('modal-profile');
      showToast('Profil délégué et signature enregistrés.', 'success');
    });

    // Firebase Auth & Sync
    async function connectFirebase(isRegister) {
      try {
        const rawJson = document.getElementById('fb-config-json').value.trim();
        const labId = document.getElementById('fb-lab-id').value.trim();
        const email = document.getElementById('fb-auth-email').value.trim();
        const pass = document.getElementById('fb-auth-password').value;

        if (rawJson) {
          const parsedCfg = JSON.parse(rawJson);
          await window.LaboDB.configureFirebase(parsedCfg, labId, true);
        }
        if (email && pass) {
          if (isRegister) {
            await window.LaboDB.registerFirebase(email, pass);
            showToast('Compte délégué créé et données synchronisées vers Firestore.', 'success');
          } else {
            await window.LaboDB.signInFirebase(email, pass);
            showToast('Authentification Firebase réussie.', 'success');
          }
        } else {
          showToast('Configuration Firebase enregistrée.', 'success');
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    }

    document.getElementById('btn-fb-save-connect').addEventListener('click', () => connectFirebase(false));
    document.getElementById('btn-fb-register').addEventListener('click', () => connectFirebase(true));
    document.getElementById('btn-fb-sync-now').addEventListener('click', async () => {
      try {
        await window.LaboDB.enqueueAllLocalRecords();
        const res = await window.LaboDB.flushSyncQueue();
        showToast(`Synchronisation terminée (${res.synced} document(s) envoyé(s)).`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('btn-fb-signout').addEventListener('click', async () => {
      await window.LaboDB.signOutFirebase();
      showToast('Déconnecté de Firebase Cloud.', 'info');
    });

    // Démo & Reset
    document.getElementById('btn-demo-load-modal').addEventListener('click', async () => {
      await window.LaboDB.seedDemoData();
      await refreshAllData();
      closeModal('modal-profile');
      showToast('Jeu de données de démonstration chargé !', 'success');
    });

    document.getElementById('btn-demo-clear-all').addEventListener('click', async () => {
      if (!window.confirm('Confirmer la suppression de toutes les données locales ?')) return;
      await window.LaboDB.clearAllData();
      state.distCart = [];
      state.distSelectedPractitionerId = null;
      await refreshAllData();
      closeModal('modal-profile');
      showToast('Base locale réinitialisée.', 'info');
    });
  }

  let deferredInstallPrompt = null;

  function setupPWAInstall() {
    const installBtn = document.getElementById('btn-install-pwa');
    if (!installBtn) return;

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      installBtn.classList.remove('hidden');
    });

    installBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      if (outcome === 'accepted') {
        showToast('LaboPocket Pro est en cours d’installation…', 'success');
      }
      deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
      showToast('LaboPocket Pro installée comme application !', 'success');
    });
  }

  // ==================== DÉMARRAGE ====================

  async function bootstrap() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    setupPWAInstall();

    await window.LaboDB.init();
    window.LaboDB.onSyncStatusChange(updateSyncPill);

    initReportControls();
    initSignaturePad();
    bindEvents();

    await refreshAllData();
    updateSyncPill(await window.LaboDB.getSyncStatus());

    // Support des raccourcis PWA (#distribution, #stock, #reports)
    const hash = window.location.hash.replace('#', '');
    if (['dashboard', 'stock', 'distribution', 'practitioners', 'reports'].includes(hash)) {
      switchView(hash);
    }
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
