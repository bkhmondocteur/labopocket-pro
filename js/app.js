/**
 * LaboPocket Pro — Contrôleur Principal de l'Application (UI/UX & Orchestration)
 */

(function () {
  'use strict';

  const APP_VERSION = '1.5.1';
  const APP_VERSION_CODE = 16;
  const REMOTE_VERSION_URL = 'https://bkhmondocteur.github.io/labopocket-pro/version.json';
  const DEFAULT_APK_URL = 'https://bkhmondocteur.github.io/labopocket-pro/downloads/LaboPocket-Pro.apk';

  const state = {
    currentView: 'dashboard',
    activeLicense: null,
    updateInfo: null,
    updateBannerDismissed: false,
    profile: null,
    medications: [],
    practitioners: [],
    movements: [],
    laboratories: [],
    activeLabId: '',
    settingsLabId: '',
    labCatalog: [],
    activeLabCatalog: [],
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
    lastReportData: null,
    pendingDuplicateConflicts: [],
    selectedDupKeepId: '',
    pendingRefId: ''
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

  function formatMedTitle(med) {
    if (!med) return '';
    return med.dosage ? `${med.nomCommercial} (${med.dosage})` : med.nomCommercial;
  }

  function formatMedSubtitle(med) {
    if (!med) return '';
    return [med.dci, med.formeGalenique, med.conditionnement].filter(Boolean).join(' • ');
  }

  function openModal(id) {
    document.getElementById(id).classList.remove('hidden');
  }

  function closeModal(id) {
    document.getElementById(id).classList.add('hidden');
  }

  // ==================== NAVIGATION & CHARGEMENT DONNÉES ====================

  async function refreshAllData() {
    const [profile, medications, practitioners, movements, laboratories, activeLabId] = await Promise.all([
      window.LaboDB.getProfile(),
      window.LaboDB.getMedications(),
      window.LaboDB.getPractitioners(),
      window.LaboDB.getMovements(),
      window.LaboDB.getLaboratories(),
      window.LaboDB.getActiveLaboratoryId()
    ]);
    state.profile = profile;
    state.medications = medications;
    state.practitioners = practitioners;
    state.movements = movements;
    state.laboratories = laboratories;
    state.activeLabId = activeLabId;
    if (!state.settingsLabId || !laboratories.some((l) => l.id === state.settingsLabId)) {
      state.settingsLabId = activeLabId || laboratories[0]?.id || '';
    }
    state.labCatalog = state.settingsLabId ? await window.LaboDB.getLabCatalog(state.settingsLabId) : [];
    state.activeLabCatalog = state.activeLabId
      ? await window.LaboDB.getLabCatalog(state.activeLabId)
      : await window.LaboDB.getLabCatalog(null);

    renderHeaderProfile();
    renderDashboard();
    renderStock();
    renderPractitioners();
    renderDistribution();
    populateReportFilterDropdowns();
    renderReports();
    renderSettingsLabsTab();
    renderSettingsPractitionersTab();
    await renderSettingsBackupTab();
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
    const activeLab = state.laboratories.find((l) => l.id === state.activeLabId);
    const labName = (activeLab ? activeLab.nom : '') || (state.activeLicense ? state.activeLicense.laboratoireNom : p.laboratoireNom);
    const delegateName = state.activeLicense ? state.activeLicense.delegueNom : p.nomComplet;

    document.getElementById('header-lab-name').textContent = labName || 'Laboratoire Pharmaceutique';
    document.getElementById('header-delegate-name').textContent = delegateName || 'Délégué Médical';
    document.getElementById('dash-greeting').textContent = `Bonjour, ${delegateName}`;
    document.getElementById('dash-lab-zone').textContent = `${labName} — Secteur : ${p.zoneGeographique || 'Non défini'}`;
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
      label.textContent = 'Cloud';
    } else {
      pill.classList.add('online');
      label.textContent = 'En ligne';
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
    document.getElementById('kpi-today-deliveries').textContent = todayDeliveries.length;
    const todayBoxesEl = document.getElementById('kpi-today-boxes');
    if (todayBoxesEl) {
      todayBoxesEl.textContent = `(${todayBoxes} bte${todayBoxes > 1 ? 's' : ''})`;
    }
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
              <div class="compact-item-title">${esc(formatMedTitle(med))}</div>
              <div class="compact-item-sub">Lot ${esc(med.numeroLot || 'N/A')} • Exp. ${formatDateFR(med.datePeremption)} • Stock : ${med.quantiteStockActuel}</div>
            </div>
            <span class="status-pill pill-${st.severity === 'danger' ? 'danger' : 'warn'}">${esc(st.label)}</span>
          </div>`
        )
        .join('');
    }

    // Derniers mouvements
    const recentContainer = document.getElementById('dash-recent-movements');
    if (state.movements.length === 0) {
      recentContainer.innerHTML = `<div class="empty-state-mini">Aucun mouvement enregistré. Ajoutez vos médicaments (1 par 1 ou via Excel) et enregistrez une remise.</div>`;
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
          const isDelivery = mov.typeMouvement === 'REMISE_PRATICIEN';
          return `
            <div class="compact-item">
              <div class="compact-item-main">
                <div class="compact-item-title">${esc(who)}</div>
                <div class="compact-item-sub">${esc(mov.medicamentNomSnapshot)} • ${window.LaboReports.formatDateTime(mov.dateHeure)}</div>
              </div>
              <div class="card-actions-row">
                ${isDelivery ? `<button type="button" class="btn btn-outline btn-xs" data-transfer-mov="${esc(mov.id)}" title="Transmettre par NFC / QR Code">NFC/QR</button>` : ''}
                <span class="status-pill ${badgeClass}">${sign}${mov.quantite} bte(s)</span>
              </div>
            </div>`;
        })
        .join('');
    }
  }

  // ==================== VUE 2 : STOCK D'ÉCHANTILLONS ====================

  function renderStock() {
    const labFilterEl = document.getElementById('stock-lab-filter');
    if (labFilterEl) {
      if (state.laboratories.length > 0) {
        labFilterEl.innerHTML = state.laboratories
          .map((l) => `<option value="${esc(l.id)}">Labo actif : ${esc(l.nom)}</option>`)
          .join('');
        labFilterEl.value = state.activeLabId || state.laboratories[0].id;
      } else {
        labFilterEl.innerHTML = `<option value="">Aucun laboratoire actif</option>`;
      }
    }

    const container = document.getElementById('stock-list-container');
    const q = state.stockSearch.trim().toLowerCase();

    const filtered = state.medications.filter((med) => {
      const st = window.LaboDB.getMedicationStatus(med);
      if (state.stockFilter === 'ok' && st.severity !== 'ok') return false;
      if (state.stockFilter === 'low' && !st.isLow && !st.isOut) return false;
      if (state.stockFilter === 'expiring' && !st.isExpiringSoon && !st.isExpired) return false;
      if (state.stockFilter === 'critical' && !st.isOut && !st.isExpired) return false;

      if (!q) return true;
      const hay = `${med.nomCommercial} ${med.dci} ${med.dosage} ${med.formeGalenique} ${med.conditionnement} ${med.numeroLot} ${med.codeBarre} ${med.laboNom || ''}`.toLowerCase();
      return hay.includes(q);
    });

    if (filtered.length === 0) {
      const msg =
        state.medications.length === 0
          ? 'Aucun médicament enregistré pour le moment. Cliquez sur « + Ajouter médicament » ou « Importer Excel (.xlsx) » pour créer la base de votre laboratoire.'
          : 'Aucun médicament ne correspond à votre recherche ou filtre.';
      container.innerHTML = `<div class="empty-state">${msg}</div>`;
      return;
    }

    container.innerHTML = filtered
      .map((med) => {
        const st = window.LaboDB.getMedicationStatus(med);
        const cardCls = st.severity === 'danger' ? 'status-danger' : st.severity === 'warn' ? 'status-warn' : '';
        const pillCls = st.severity === 'danger' ? 'pill-danger' : st.severity === 'warn' ? 'pill-warn' : 'pill-ok';
        const sub = formatMedSubtitle(med);

        return `
        <article class="card stock-card ${cardCls}">
          <div class="card-top-row">
            <div>
              <h3 class="card-title-main">${esc(formatMedTitle(med))}</h3>
              ${sub ? `<p class="card-sub-main">${esc(sub)}</p>` : ''}
            </div>
            <span class="status-pill ${pillCls}">${esc(st.label)}</span>
          </div>

          <div class="meta-tags">
            ${med.laboNom ? `<span class="meta-tag">Labo : <strong>${esc(med.laboNom)}</strong></span>` : ''}
            <span class="meta-tag">Lot : <strong>${esc(med.numeroLot || 'N/A')}</strong></span>
            <span class="meta-tag">Exp : <strong>${formatDateFR(med.datePeremption)}</strong></span>
            ${med.codeBarre ? `<span class="meta-tag">QR/Code : ${esc(med.codeBarre)}</span>` : ''}
          </div>

          <div class="stock-qty-bar">
            <div>
              <span class="qty-big">${med.quantiteStockActuel}</span>
              <span class="card-sub-main">boîte(s)/flacon(s) (seuil ${med.seuilAlerteStock})</span>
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
          .map((m) => `<option value="${esc(m.id)}">${esc(formatMedTitle(m))} — Stock : ${m.quantiteStockActuel}</option>`)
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
    document.getElementById('med-qty').value = mode === 'new_or_edit' && !medId ? 0 : 20;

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

      banner.innerHTML = `<strong>Code reconnu :</strong> ${esc(formatMedTitle(found))} — Stock actuel : <strong>${found.quantiteStockActuel}</strong>${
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
            ? `<strong>Produit :</strong> ${esc(formatMedTitle(found))} — Stock : <strong>${found.quantiteStockActuel}</strong> boîte(s)`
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
    const delBtn = document.getElementById('btn-delete-med-modal');

    if (delBtn) {
      delBtn.classList.toggle('hidden', !(mode === 'new_or_edit' && Boolean(editId)));
    }

    if (mode === 'add_existing') {
      existingGroup.classList.remove('hidden');
      fieldsGroup.classList.add('hidden');
      qtyLabel.textContent = 'Quantité reçue du laboratoire *';
      qtyInput.min = '1';
      if (Number(qtyInput.value) < 1) qtyInput.value = '20';
    } else if (mode === 'return_expired') {
      existingGroup.classList.remove('hidden');
      fieldsGroup.classList.add('hidden');
      qtyLabel.textContent = 'Quantité retournée / détruite *';
      qtyInput.min = '1';
      if (Number(qtyInput.value) < 1) qtyInput.value = '1';
    } else {
      existingGroup.classList.add('hidden');
      fieldsGroup.classList.remove('hidden');

      const labSel = document.getElementById('med-labo-id');
      if (labSel) {
        labSel.innerHTML =
          `<option value="">— Général / Non rattaché —</option>` +
          state.laboratories.map((l) => `<option value="${esc(l.id)}">${esc(l.nom)}</option>`).join('');
      }

      const labPicker = document.getElementById('med-lab-catalog-select');
      const labPickerGroup = document.getElementById('med-lab-picker-group');
      if (labPicker && labPickerGroup) {
        labPicker.innerHTML =
          `<option value="">— Saisie libre ou choisir dans le catalogue labo —</option>` +
          state.activeLabCatalog
            .map((item) => {
              const info = [item.dci, item.numeroLot ? `Lot ${item.numeroLot}` : ''].filter(Boolean).join(' • ');
              return `<option value="${esc(item.id)}">${esc(formatMedTitle(item))}${info ? ` (${esc(info)})` : ''}</option>`;
            })
            .join('');
        labPickerGroup.classList.toggle('hidden', Boolean(editId) || state.activeLabCatalog.length === 0);
      }

      const med = editId ? state.medications.find((m) => m.id === editId) : null;
      if (med) {
        state.pendingRefId = med.refId || '';
        if (labSel) {
          labSel.value = med.laboId || state.activeLabId || '';
          labSel.disabled = true;
        }
        document.getElementById('med-nom').value = med.nomCommercial;
        document.getElementById('med-dci').value = med.dci || '';
        document.getElementById('med-dosage').value = med.dosage || '';
        document.getElementById('med-forme').value = med.formeGalenique || 'Comprimé';
        document.getElementById('med-cond').value = med.conditionnement || '';
        document.getElementById('med-barcode').value = med.codeBarre || '';
        document.getElementById('med-lot').value = med.numeroLot || '';
        document.getElementById('med-expiry').value = med.datePeremption || '';
        document.getElementById('med-threshold').value = med.seuilAlerteStock || 10;
        qtyLabel.textContent = 'Quantité en stock (optionnelle)';
        qtyInput.min = '0';
        qtyInput.value = med.quantiteStockActuel;
      } else {
        state.pendingRefId = '';
        document.getElementById('form-medication').reset();
        document.getElementById('med-supply-mode').value = 'new_or_edit';
        document.getElementById('med-id').value = '';
        if (labSel) {
          labSel.value = state.activeLabId || state.laboratories[0]?.id || '';
          labSel.disabled = Boolean(state.activeLabId);
        }
        document.getElementById('med-forme').value = 'Comprimé';
        document.getElementById('med-threshold').value = '10';
        qtyLabel.textContent = 'Quantité initiale (optionnelle)';
        qtyInput.min = '0';
        qtyInput.value = '0';
      }
      document.getElementById('med-barcode-suggestion')?.classList.add('hidden');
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
    const rawQty = document.getElementById('med-qty').value;
    const qty = rawQty === '' ? 0 : Math.max(0, Math.floor(Number(rawQty) || 0));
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
        const laboId = document.getElementById('med-labo-id')?.value || '';
        const medPayload = {
          id: editId || undefined,
          laboId,
          nomCommercial: document.getElementById('med-nom').value,
          dci: document.getElementById('med-dci').value,
          dosage: document.getElementById('med-dosage').value,
          formeGalenique: document.getElementById('med-forme').value || 'Comprimé',
          conditionnement: document.getElementById('med-cond').value,
          codeBarre: document.getElementById('med-barcode').value,
          numeroLot: document.getElementById('med-lot').value,
          datePeremption: document.getElementById('med-expiry').value,
          seuilAlerteStock: document.getElementById('med-threshold').value,
          quantiteStockActuel: qty
        };

        if (isNew && laboId) {
          // Ajoute au catalogue commun du laboratoire (ou réutilise une fiche existante choisie) et crée le lot individuel du délégué
          await window.LaboDB.saveLabCatalogItem({
            ...medPayload,
            id: state.pendingRefId || undefined,
            laboId,
            quantite: qty
          });
          state.pendingRefId = '';
        } else {
          const prevMed = editId ? state.medications.find((m) => m.id === editId) : null;
          const saved = await window.LaboDB.saveMedication({
            ...(prevMed || {}),
            ...medPayload
          });
          if (saved.refId && saved.laboId) {
            await window.LaboDB.saveLabCatalogItem(
              {
                id: saved.refId,
                laboId: saved.laboId,
                nomCommercial: saved.nomCommercial,
                dci: saved.dci,
                dosage: saved.dosage,
                formeGalenique: saved.formeGalenique,
                conditionnement: saved.conditionnement,
                datePeremption: saved.datePeremption,
                numeroLot: saved.numeroLot,
                codeBarre: saved.codeBarre,
                quantite: saved.quantiteStockActuel,
                seuilAlerteStock: saved.seuilAlerteStock
              },
              { syncToStock: false }
            );
          }

          if (isNew && qty > 0) {
            await window.LaboDB._saveWithSync(window.LABO_STORES.MOVEMENTS, {
              id: window.LaboDB.generateId('mov'),
              typeMouvement: 'ENTREE_LABO',
              dateHeure: new Date().toISOString(),
              medicamentId: saved.id,
              medicamentNomSnapshot: window.LaboDB.buildMedicationSnapshotName(saved),
              medicamentDciSnapshot: saved.dci,
              medicamentDosageSnapshot: saved.dosage,
              numeroLot: saved.numeroLot,
              quantite: qty,
              praticienId: null,
              praticienNomSnapshot: null,
              praticienProfessionSnapshot: null,
              praticienSpecialiteSnapshot: null,
              praticienLieuExerciceSnapshot: null,
              commentaire: comment || 'Création médicament & dotation initiale'
            });
          }
        }
        showToast(isNew ? 'Nouveau médicament ajouté.' : 'Fiche médicament mise à jour.', 'success');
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
            <strong>${esc(formatMedTitle(m))}</strong>
            <div class="compact-item-sub">${esc([m.dci, m.numeroLot ? `Lot ${m.numeroLot}` : '', `Dispo : ${m.quantiteStockActuel}`].filter(Boolean).join(' • '))}</div>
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
            <strong>${esc(formatMedTitle(med))}</strong>
            <div class="compact-item-sub">Lot ${esc(med.numeroLot || 'N/A')} • Stock disponible : <strong>${maxStock}</strong></div>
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
      if (created && created.length > 0) {
        openRemiseTransferModal(created);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ==================== TRANSFERT REMISE NFC & QR CODE -> DOCPOCKET MEDOC ====================

  function buildRemiseTransferPayload(movements) {
    const first = movements[0];
    const activeLab = state.laboratories.find((l) => l.id === state.activeLabId);
    const labName = (activeLab ? activeLab.nom : '') || state.activeLicense?.laboratoireNom || state.profile?.laboratoireNom || '';
    const delegateName = state.activeLicense?.delegueNom || state.profile?.nomComplet || '';

    const items = movements.map((mov) => {
      const med = state.medications.find((m) => m.id === mov.medicamentId);
      const nom = med ? med.nomCommercial : (mov.medicamentNomSnapshot || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
      const dosageStr = med ? [med.dosage, med.conditionnement].filter(Boolean).join(' — ') : mov.medicamentDosageSnapshot || '';
      return {
        n: nom,
        d: med ? med.dci || '' : mov.medicamentDciSnapshot || '',
        f: med ? med.formeGalenique || 'Comprimé' : 'Comprimé',
        c: dosageStr,
        l: mov.numeroLot || (med ? med.numeroLot : '') || '',
        e: med ? med.datePeremption || '' : '',
        b: med ? med.codeBarre || '' : '',
        q: Number(mov.quantite) || 1
      };
    });

    const data = {
      v: 1,
      id: first.id,
      dt: first.dateHeure,
      lab: labName,
      del: delegateName,
      items
    };
    return {
      payloadStr: `LBP1:${JSON.stringify(data)}`,
      data,
      practitionerName: first.praticienNomSnapshot || 'Praticien'
    };
  }

  function renderRemiseNfcBox(status, msg) {
    const box = document.getElementById('remise-nfc-box');
    if (!box) return;

    if (!window.AndroidBridge || typeof window.AndroidBridge.startNfcRemiseTransfer !== 'function') {
      box.innerHTML = `<strong>NFC (Téléphone ↔ Téléphone) :</strong> Disponible sur l'<strong>APK Android</strong>. Utilisez le QR Code ci-dessous pour scanner directement avec DocPocket Medoc.`;
      return;
    }

    if (status === 'acked') {
      box.innerHTML = `<strong style="color:var(--ok);">✓ ${esc(msg || 'Remise reçue par le médecin via NFC !')}</strong>`;
    } else if (status === 'sending') {
      box.innerHTML = `<strong style="color:var(--navy);">${esc(msg || 'Transfert NFC en cours…')}</strong>`;
    } else if (status === 'disabled') {
      box.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
        <span style="color:var(--warn);font-weight:600;">${esc(msg)}</span>
        <button type="button" class="btn btn-navy btn-xs" id="btn-enable-nfc-settings">Activer NFC</button>
      </div>`;
      const btn = document.getElementById('btn-enable-nfc-settings');
      if (btn) btn.addEventListener('click', () => window.AndroidBridge.openNfcSettings());
    } else if (status === 'unsupported') {
      box.innerHTML = `<span style="color:var(--text-muted);">${esc(msg)} Utilisez le QR Code ci-dessous.</span>`;
    } else {
      box.innerHTML = `<strong style="color:var(--navy);">NFC actif :</strong> ${esc(msg || 'Approchez le téléphone du médecin (DocPocket Medoc).')}`;
    }
  }

  function openRemiseTransferModal(movementsOrSingle) {
    const list = Array.isArray(movementsOrSingle) ? movementsOrSingle : [movementsOrSingle];
    if (!list.length || !list[0]) return;

    // Regrouper automatiquement toutes les lignes d'une même visite (même dateHeure + praticienId)
    const anchor = list[0];
    const visitMovs = state.movements.filter(
      (m) => m.typeMouvement === 'REMISE_PRATICIEN' && m.dateHeure === anchor.dateHeure && m.praticienId === anchor.praticienId
    );
    const group = visitMovs.length > 0 ? visitMovs : list;

    const { payloadStr, data, practitionerName } = buildRemiseTransferPayload(group);
    state.lastRemisePayload = payloadStr;

    const totalBoxes = data.items.reduce((s, x) => s + (Number(x.q) || 0), 0);
    document.getElementById('remise-transfer-summary').innerHTML = `
      <strong>Bénéficiaire :</strong> ${esc(practitionerName)}<br>
      <strong>Contenu :</strong> ${data.items.length} médicament(s) — <strong>${totalBoxes} boîte(s)</strong>
    `;

    const qrWrap = document.getElementById('remise-qr-container');
    if (typeof window.qrcode === 'function') {
      try {
        window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs['UTF-8'];
        const qr = window.qrcode(0, 'M');
        qr.addData(payloadStr, 'Byte');
        qr.make();
        qrWrap.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
      } catch (e) {
        qrWrap.innerHTML = `<div class="empty-state-mini">QR trop volumineux (${payloadStr.length} car.). Utilisez NFC ou scindez la remise.</div>`;
      }
    } else {
      qrWrap.innerHTML = `<div class="empty-state-mini">Générateur QR indisponible hors-ligne.</div>`;
    }

    document.getElementById('remise-transfer-items').innerHTML = data.items
      .map(
        (it) => `
      <div class="compact-item">
        <div class="compact-item-main">
          <div class="compact-item-title">${esc(it.n)} ${it.c ? `(${esc(it.c)})` : ''}</div>
          <div class="compact-item-sub">${esc([it.d, it.f, it.l ? `Lot ${it.l}` : '', it.e ? `Exp ${formatDateFR(it.e)}` : ''].filter(Boolean).join(' • '))}</div>
        </div>
        <span class="status-pill pill-gold">${it.q} bte(s)</span>
      </div>`
      )
      .join('');

    window.onAndroidNfcStatus = (status, msg) => {
      renderRemiseNfcBox(status, msg);
      if (status === 'acked') {
        showToast(msg || 'Remise transmise par NFC au médecin !', 'success');
      }
    };

    if (window.AndroidBridge && typeof window.AndroidBridge.startNfcRemiseTransfer === 'function') {
      renderRemiseNfcBox('ready', 'Activation NFC en cours…');
      window.AndroidBridge.startNfcRemiseTransfer(payloadStr);
    } else {
      renderRemiseNfcBox('web', '');
    }

    openModal('modal-remise-transfer');
  }

  function closeRemiseTransferModal() {
    if (window.AndroidBridge && typeof window.AndroidBridge.stopNfcRemiseTransfer === 'function') {
      window.AndroidBridge.stopNfcRemiseTransfer();
    }
    closeModal('modal-remise-transfer');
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
      state.medications.map((m) => `<option value="${esc(m.id)}">${esc(formatMedTitle(m))}</option>`).join('');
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
      movementType: document.getElementById('report-filter-type')?.value || 'all',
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
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:1.5rem;">Aucun mouvement enregistré sur cette période avec les filtres sélectionnés.</td></tr>`;
    } else {
      tbody.innerHTML = reportData.rows
        .map((r) => {
          const isRemise = r.typeMouvement === 'REMISE_PRATICIEN';
          const isEntree = r.typeMouvement === 'ENTREE_LABO';
          const pillCls = isEntree ? 'mov-type-entree' : isRemise ? 'mov-type-remise' : 'mov-type-retour';
          const pillLbl = window.LaboReports.getMovementTypeLabel(r.typeMouvement);
          const qtyPrefix = isEntree ? '+' : isRemise ? '' : '-';
          const benef = isRemise ? r.praticienNomSnapshot : (r.commentaire || pillLbl);
          const prof = isRemise
            ? `${esc(r.praticienProfessionSnapshot)}<br><span class="compact-item-sub">${esc(r.praticienSpecialiteSnapshot || '')}</span>`
            : `<span class="compact-item-sub">Stock Délégué</span>`;
          const lieu = isRemise ? (r.praticienLieuExerciceSnapshot || '-') : (r.laboNom || '-');
          return `
        <tr>
          <td>${esc(window.LaboReports.formatDateTime(r.dateHeure))}<br><span class="mov-type-pill ${pillCls}">${esc(pillLbl)}</span>${
            isRemise
              ? ` <button type="button" class="btn btn-outline btn-xs" style="margin-top:0.2rem;" data-transfer-mov="${esc(r.id)}">NFC / QR</button>`
              : ''
          }</td>
          <td><strong>${esc(r.medicamentNomSnapshot)}</strong><br><span class="compact-item-sub">Lot : ${esc(r.numeroLot || 'N/A')}</span></td>
          <td class="num-col">${qtyPrefix}${r.quantite}</td>
          <td><strong>${esc(benef)}</strong></td>
          <td>${prof}</td>
          <td>${esc(lieu)}</td>
        </tr>`;
        })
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
    const licBox = document.getElementById('settings-license-box');
    const nomInput = document.getElementById('prof-nom');
    const matriculeInput = document.getElementById('prof-matricule');
    const laboInput = document.getElementById('prof-labo');

    nomInput.value = (state.activeLicense ? state.activeLicense.delegueNom : p.nomComplet) || '';
    matriculeInput.value = (state.activeLicense && state.activeLicense.orderNumber) || p.matricule || '';
    laboInput.value = (state.activeLicense ? state.activeLicense.laboratoireNom : p.laboratoireNom) || '';
    document.getElementById('prof-zone').value = p.zoneGeographique || '';
    document.getElementById('prof-tel').value = p.telephone || '';

    if (state.activeLicense) {
      nomInput.readOnly = true;
      matriculeInput.readOnly = true;
      laboInput.readOnly = true;
      if (licBox) {
        const lic = state.activeLicense;
        const isTrial = Boolean(lic.isTrial || String(lic.licenseKey || '').startsWith('GRATUIT-'));
        const remDays = window.LaboLicense.getRemainingDays(lic);
        const expText = lic.expiresAt || lic.expiryDate ? window.LaboLicense.formatExpiryFr(lic.expiresAt || lic.expiryDate) : 'Illimitée';
        const dlgId = lic.delegueId || (lic.tenantId ? `DLG-${lic.tenantId.toUpperCase()}` : '—');
        const statusLine = isTrial
          ? `<span style="color:#B45309;font-weight:700;">Essai gratuit 3 mois — ${remDays} jour(s) restant(s) (expire le ${esc(expText)})</span>`
          : `<span style="color:var(--ok);font-weight:700;">Licence complète active${lic.expiryDate ? ` (échéance : ${esc(expText)})` : ''}</span>`;
        licBox.innerHTML = `${statusLine}<br><strong>Clé :</strong> <code>${esc(lic.licenseKey)}</code> • <strong>ID Délégué :</strong> <code>${esc(dlgId)}</code><br>
          <strong>Laboratoire :</strong> ${esc(lic.laboratoireNom)} • <strong>Délégué :</strong> ${esc(lic.delegueNom)} • <strong>N° Ordre :</strong> ${esc(lic.orderNumber || p.matricule || '—')}`;
      }
    } else {
      nomInput.readOnly = false;
      matriculeInput.readOnly = false;
      laboInput.readOnly = false;
    }

    loadSignatureToCanvas(p.signatureBase64 || '');

    const cfgMeta = await window.LaboDB.getById(window.LABO_STORES.META, 'firebase_config');
    document.getElementById('fb-config-json').value = cfgMeta ? JSON.stringify(cfgMeta.value, null, 2) : '';
    document.getElementById('fb-lab-id').value = (cfgMeta && cfgMeta.laboratoireId) || window.LaboDB.laboratoireId || '';

    switchProfileTab(tabName);
    renderFirebaseStatusBox(await window.LaboDB.getSyncStatus());
    renderSettingsLabsTab();
    renderSettingsPractitionersTab();
    await renderSettingsBackupTab();
    renderUpdateStatusBox();
    openModal('modal-profile');
  }

  // ==================== RÉGLAGES : BASES LABOS, PRATICIENS & SAUVEGARDE ====================

  function parseSpreadsheetOrJsonFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Impossible de lire le fichier sélectionné.'));

      if (/\.json$/i.test(file.name)) {
        reader.onload = () => {
          try {
            const parsed = JSON.parse(reader.result);
            resolve(Array.isArray(parsed) ? parsed : parsed.items || parsed.data || []);
          } catch (e) {
            reject(new Error('Fichier JSON invalide.'));
          }
        };
        reader.readAsText(file);
        return;
      }

      if (typeof XLSX === 'undefined') {
        reject(new Error('Bibliothèque SheetJS (xlsx) indisponible hors-ligne pour lire ce tableur.'));
        return;
      }

      reader.onload = (e) => {
        try {
          const wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array', cellDates: false });
          const firstSheet = wb.Sheets[wb.SheetNames[0]];
          const rows = XLSX.utils.sheet_to_json(firstSheet, { defval: '' });
          resolve(rows);
        } catch (err) {
          reject(new Error('Impossible de lire le fichier Excel/CSV : ' + err.message));
        }
      };
      reader.readAsArrayBuffer(file);
    });
  }

  function normalizeColHeader(str) {
    return String(str || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function findMatchedCol(row, candidates) {
    const entries = Object.keys(row).map((k) => ({ key: k, norm: normalizeColHeader(k) }));
    for (const rawCand of candidates) {
      const cand = normalizeColHeader(rawCand);
      const exact = entries.find((e) => e.norm === cand && String(row[e.key] ?? '').trim() !== '');
      if (exact) return { key: exact.key, norm: exact.norm, rawValue: row[exact.key] };
    }
    for (const rawCand of candidates) {
      const cand = normalizeColHeader(rawCand);
      const partial = entries.find((e) => e.norm.includes(cand) && String(row[e.key] ?? '').trim() !== '');
      if (partial) return { key: partial.key, norm: partial.norm, rawValue: row[partial.key] };
    }
    return null;
  }

  function pickCol(row, candidates) {
    const hit = findMatchedCol(row, candidates);
    return hit ? String(hit.rawValue).trim() : '';
  }

  function normalizeExcelDate(rawVal) {
    if (rawVal === null || rawVal === undefined || rawVal === '') return '';

    const pad2 = (n) => String(n).padStart(2, '0');
    const buildIso = (y, m, d) => {
      if (!y || m < 1 || m > 12 || d < 1 || d > 31) return '';
      return `${y}-${pad2(m)}-${pad2(d)}`;
    };

    if (typeof rawVal === 'number' && typeof XLSX !== 'undefined' && XLSX.SSF && XLSX.SSF.parse_date_code) {
      const parsed = XLSX.SSF.parse_date_code(rawVal);
      if (parsed && parsed.y && parsed.m && parsed.d) {
        return buildIso(parsed.y, parsed.m, parsed.d);
      }
    }

    const s = String(rawVal).trim();
    if (!s) return '';

    if (/^\d{5}$/.test(s) && Number(s) > 25000 && Number(s) < 85000 && typeof XLSX !== 'undefined' && XLSX.SSF?.parse_date_code) {
      const parsed = XLSX.SSF.parse_date_code(Number(s));
      if (parsed && parsed.y && parsed.m && parsed.d) {
        return buildIso(parsed.y, parsed.m, parsed.d);
      }
    }

    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return buildIso(Number(m[1]), Number(m[2]), Number(m[3]));

    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (m) {
      let y = Number(m[3]);
      if (y < 100) y += 2000;
      return buildIso(y, Number(m[2]), Number(m[1]));
    }

    m = s.match(/^(\d{1,2})[-/.](\d{4})$/);
    if (m) {
      const month = Number(m[1]);
      const year = Number(m[2]);
      if (month >= 1 && month <= 12) {
        const lastDay = new Date(year, month, 0).getDate();
        return buildIso(year, month, lastDay);
      }
    }

    m = s.match(/^(\d{4})[-/.](\d{1,2})$/);
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      if (month >= 1 && month <= 12) {
        const lastDay = new Date(year, month, 0).getDate();
        return buildIso(year, month, lastDay);
      }
    }

    return '';
  }

  function formatConditionnementFromCol(hit) {
    if (!hit) return '';
    const val = String(hit.rawValue ?? '').trim();
    if (!val) return '';
    if (/^\d+$/.test(val)) {
      if (hit.norm.includes('flacon') && !hit.norm.includes('boite')) return `Flacon de ${val}`;
      return `Boîte de ${val}`;
    }
    return val;
  }

  function normalizeOptionalQty(rawVal) {
    if (rawVal === null || rawVal === undefined) return null;
    const s = String(rawVal).trim().replace(',', '.');
    if (!s) return null;
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.floor(n);
  }

  function downloadLabExcelTemplate() {
    if (typeof XLSX === 'undefined') {
      showToast('SheetJS indisponible hors-ligne.', 'error');
      return;
    }
    const headers = [
      'Nom du médicament',
      'DCI',
      'Forme galénique',
      'Boîte / Flacon (Conditionnement)',
      'Date de péremption',
      'Numéro du lot',
      'Code QR / Code-barres',
      'Quantité'
    ];
    const ws = XLSX.utils.aoa_to_sheet([headers]);
    ws['!cols'] = headers.map((h) => ({ wch: Math.max(18, h.length + 3) }));

    const guideRows = [
      ['Colonne', 'Obligatoire ?', 'Format attendu / Exemples'],
      ['Nom du médicament', 'Oui', 'Ex : Nom commercial du produit (avec dosage si souhaité)'],
      ['DCI', 'Recommandé', 'Dénomination Commune Internationale'],
      ['Forme galénique', 'Recommandé', 'Comprimé, Gélule, Sirop, Flacon, Injectable, Sachet…'],
      ['Boîte / Flacon (Conditionnement)', 'Recommandé', 'Ex : Boîte de 30, Flacon de 150 ml (ou un nombre ex : 30)'],
      ['Date de péremption', 'Recommandé', 'Format AAAA-MM-JJ, JJ/MM/AAAA, MM/AAAA ou date Excel'],
      ['Numéro du lot', 'Recommandé', 'Ex : LOT26A04'],
      ['Code QR / Code-barres', 'Optionnel', 'EAN-13, GTIN, DataMatrix GS1 ou chaîne QR Code'],
      ['Quantité', 'Optionnelle', 'Nombre entier (laisser vide si non connue)']
    ];
    const wsGuide = XLSX.utils.aoa_to_sheet(guideRows);
    wsGuide['!cols'] = [{ wch: 32 }, { wch: 15 }, { wch: 62 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Medicaments');
    XLSX.utils.book_append_sheet(wb, wsGuide, 'Guide_Colonnes');
    XLSX.writeFile(wb, 'Modele_Medicaments_Laboratoire.xlsx');
  }

  async function importExcelForLaboratory(file, targetLabId, { replace = false } = {}) {
    let labId = targetLabId;
    if (!labId) {
      if (state.laboratories.length > 0) {
        labId = state.activeLabId || state.laboratories[0].id;
      } else {
        const defaultLabName =
          (state.activeLicense && state.activeLicense.laboratoireNom) ||
          (state.profile && state.profile.laboratoireNom) ||
          'Mon Laboratoire';
        const createdLab = await window.LaboDB.saveLaboratory({ nom: defaultLabName });
        await window.LaboDB.setActiveLaboratoryId(createdLab.id);
        labId = createdLab.id;
        state.settingsLabId = labId;
      }
    }

    const rawRows = await parseSpreadsheetOrJsonFile(file);
    const mapped = rawRows
      .map((r) => {
        const condHit = findMatchedCol(r, [
          'boite de combien',
          'flacon de combien',
          'boite / flacon',
          'boite ou flacon',
          'conditionnement',
          'presentation',
          'colisage',
          'contenance',
          'boite',
          'flacon'
        ]);
        const expHit = findMatchedCol(r, [
          'date de peremption',
          'date peremption',
          'peremption',
          'date d expiration',
          'date expiration',
          'expiration',
          'date exp',
          'dlc',
          'validite',
          'expiry',
          'exp'
        ]);
        const qtyHit = findMatchedCol(r, ['quantite', 'qte', 'stock initial', 'stock', 'nb boites', 'nombre']);

        return {
          nomCommercial: pickCol(r, [
            'nom du medicament',
            'nom medicament',
            'nom commercial',
            'medicament',
            'specialite',
            'produit',
            'designation',
            'drug name',
            'nom'
          ]),
          dci: pickCol(r, ['dci', 'principe actif', 'substance active', 'molecule', 'inn']),
          dosage: pickCol(r, ['dosage', 'dose', 'concentration']),
          formeGalenique: pickCol(r, ['forme galenique', 'galenique', 'forme']) || 'Comprimé',
          conditionnement: formatConditionnementFromCol(condHit),
          datePeremption: normalizeExcelDate(expHit ? expHit.rawValue : ''),
          numeroLot: pickCol(r, ['numero du lot', 'numero de lot', 'num lot', 'no lot', 'n lot', 'lot', 'batch']),
          codeBarre: pickCol(r, [
            'code qr / code-barres',
            'code qr ou code a barre',
            'code qr',
            'qrcode',
            'code a barres',
            'code a barre',
            'code-barres',
            'code barre',
            'barcode',
            'gtin',
            'ean',
            'cip',
            'qr',
            'code'
          ]),
          quantite: normalizeOptionalQty(qtyHit ? qtyHit.rawValue : null),
          seuilAlerteStock: Number(pickCol(r, ['seuil', 'alerte'])) || 10
        };
      })
      .filter((item) => item.nomCommercial);

    if (mapped.length === 0) {
      throw new Error('Aucune ligne valide trouvée (vérifiez la colonne « Nom du médicament »).');
    }

    const res = await window.LaboDB.importLabCatalogItems(labId, mapped, { replace });
    await refreshAllData();
    const lab = state.laboratories.find((l) => l.id === labId);
    showToast(
      `${lab ? lab.nom + ' : ' : ''}${res.imported} ajouté(s), ${res.updated} mis à jour dans le catalogue et le stock.`,
      'success'
    );
  }

  function renderSettingsLabsTab() {
    const sel = document.getElementById('settings-lab-select');
    const listEl = document.getElementById('settings-lab-catalog-list');
    const countEl = document.getElementById('lab-catalog-count');
    if (!sel || !listEl) return;

    if (state.laboratories.length === 0) {
      sel.innerHTML = '<option value="">Aucun laboratoire configuré — créez-en un à droite</option>';
      countEl.textContent = '0';
      listEl.innerHTML = `<div class="empty-state-mini">Créez votre premier laboratoire ci-dessus pour constituer sa base de médicaments.</div>`;
      return;
    }

    sel.innerHTML = state.laboratories
      .map((l) => {
        const isActive = l.id === state.activeLabId;
        return `<option value="${esc(l.id)}">${esc(l.nom)}${isActive ? ' ★ (Actif)' : ''}</option>`;
      })
      .join('');
    sel.value = state.settingsLabId || state.laboratories[0].id;

    countEl.textContent = state.labCatalog.length;
    if (state.labCatalog.length === 0) {
      listEl.innerHTML = `<div class="empty-state-mini">Aucun médicament dans la base de ce laboratoire. Importez un fichier Excel/CSV ou ajoutez une référence ci-dessus.</div>`;
      return;
    }

    listEl.innerHTML = state.labCatalog
      .map((item) => {
        const metaLine = [
          item.dci || '',
          item.formeGalenique || '',
          item.conditionnement || '',
          item.codeBarre ? `Code : ${item.codeBarre}` : ''
        ]
          .filter(Boolean)
          .join(' • ');

        return `
      <div class="compact-item">
        <div class="compact-item-main">
          <div class="compact-item-title">${esc(formatMedTitle(item))}</div>
          ${metaLine ? `<div class="compact-item-sub">${esc(metaLine)}</div>` : ''}
        </div>
        <div class="card-actions-row">
          <button type="button" class="btn btn-gold btn-xs" data-labmed-to-stock="${esc(item.id)}">+ Mon lot</button>
          <button type="button" class="btn btn-danger-outline btn-xs" data-labmed-del="${esc(item.id)}">&times;</button>
        </div>
      </div>`;
      })
      .join('');
  }

  function renderSettingsPractitionersTab() {
    const statsEl = document.getElementById('settings-prac-stats');
    const listEl = document.getElementById('settings-practitioners-list');
    if (!statsEl || !listEl) return;

    const doctors = state.practitioners.filter((p) => p.profession === 'Médecin').length;
    const pharmacists = state.practitioners.filter((p) => p.profession === 'Pharmacien').length;
    const dentists = state.practitioners.filter((p) => p.profession === 'Dentiste').length;

    statsEl.innerHTML = `
      <div class="stat-metric"><span class="stat-num">${doctors}</span><span class="stat-desc">Médecins</span></div>
      <div class="stat-metric"><span class="stat-num">${pharmacists}</span><span class="stat-desc">Pharmaciens</span></div>
      <div class="stat-metric"><span class="stat-num">${dentists}</span><span class="stat-desc">Dentistes</span></div>
    `;

    if (state.practitioners.length === 0) {
      listEl.innerHTML = `<div class="empty-state-mini">Aucun praticien enregistré. Importez un fichier Excel/CSV ou ajoutez un praticien.</div>`;
      return;
    }

    listEl.innerHTML = state.practitioners
      .map(
        (p) => `
      <div class="compact-item">
        <div class="compact-item-main">
          <div class="compact-item-title">${esc(p.titre)} ${esc(p.nomComplet)}</div>
          <div class="compact-item-sub">${esc(p.profession)} • ${esc(p.specialite)} — ${esc(p.lieuExercice)}</div>
        </div>
        <button type="button" class="btn btn-danger-outline btn-xs" data-settings-prac-del="${esc(p.id)}">&times;</button>
      </div>`
      )
      .join('');
  }

  async function renderSettingsBackupTab() {
    const statusBox = document.getElementById('backup-folder-status-box');
    const listEl = document.getElementById('backup-list-container');
    const autoChk = document.getElementById('chk-auto-backup');
    if (!statusBox || !listEl) return;

    autoChk.checked = await window.LaboDB.isAutoBackupEnabled();
    const { internal, folderFiles, dirStatus } = await window.LaboDB.listLocalBackups();

    if (dirStatus.configured) {
      const permText =
        dirStatus.permission === 'granted'
          ? 'Accès actif'
          : 'Cliquez sur « Sauvegarder maintenant » pour réautoriser l’accès au dossier';
      statusBox.innerHTML = `<strong>Dossier local sélectionné :</strong> <code>${esc(dirStatus.dirName)}</code><br>Statut : ${esc(permText)}`;
    } else if (dirStatus.supported) {
      statusBox.innerHTML = `<strong>Aucun dossier physique sélectionné.</strong> Cliquez sur « Choisir / Créer dossier de sauvegarde » pour stocker vos sauvegardes directement sur votre disque, ou utilisez les instantanés du navigateur ci-dessous.`;
    } else {
      statusBox.innerHTML = `<strong>Mode navigateur :</strong> la sélection directe de dossier disque n’est pas disponible sur ce navigateur. Les instantanés rotatifs (5 max) et l’export/import de fichier <code>.json</code> sont pleinement actifs.`;
    }

    const htmlParts = [];
    if (folderFiles.length > 0) {
      htmlParts.push(`<div class="compact-item-sub" style="font-weight:700;color:var(--navy);">Fichiers du dossier « ${esc(dirStatus.dirName)} »</div>`);
      folderFiles.forEach((f) => {
        const kb = (f.sizeBytes / 1024).toFixed(1);
        const fileKey = f.id || f.name;
        htmlParts.push(`
          <div class="compact-item">
            <div class="compact-item-main">
              <div class="compact-item-title">${esc(f.name)}</div>
              <div class="compact-item-sub">${window.LaboReports.formatDateTime(f.lastModified)} • ${kb} Ko</div>
            </div>
            <button type="button" class="btn btn-gold btn-xs" data-restore-folder-file="${esc(fileKey)}">Restaurer</button>
          </div>`);
      });
    }

    if (internal.length > 0) {
      htmlParts.push(`<div class="compact-item-sub" style="font-weight:700;color:var(--navy);margin-top:0.35rem;">Instantanés locaux intégrés (5 derniers)</div>`);
      internal.forEach((snap) => {
        const kb = (snap.sizeBytes / 1024).toFixed(1);
        htmlParts.push(`
          <div class="compact-item">
            <div class="compact-item-main">
              <div class="compact-item-title">${esc(snap.filename)} ${snap.auto ? '(Auto)' : ''}</div>
              <div class="compact-item-sub">${window.LaboReports.formatDateTime(snap.createdAt)} • ${kb} Ko</div>
            </div>
            <div class="card-actions-row">
              <button type="button" class="btn btn-outline btn-xs" data-download-internal-bkp="${esc(snap.id)}">Télécharger</button>
              <button type="button" class="btn btn-gold btn-xs" data-restore-internal-bkp="${esc(snap.id)}">Restaurer</button>
            </div>
          </div>`);
      });
    }

    listEl.innerHTML =
      htmlParts.length > 0
        ? htmlParts.join('')
        : `<div class="empty-state-mini">Aucune sauvegarde enregistrée pour le moment. Cliquez sur « Sauvegarder maintenant ».</div>`;
  }

  function downloadTextFile(filename, content, mimeType = 'application/json') {
    if (window.AndroidBridge && typeof window.AndroidBridge.saveBase64File === 'function') {
      try {
        const bytes = new TextEncoder().encode(content);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        window.AndroidBridge.saveBase64File(filename, mimeType, btoa(bin));
        return;
      } catch (e) {
        // Fallback standard
      }
    }
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function setupAndroidBridge() {
    if (!window.AndroidBridge) return;

    window.onAndroidFileSaved = (msg, ok) => {
      showToast(msg || (ok ? 'Fichier enregistré dans Téléchargements.' : 'Erreur d’enregistrement.'), ok ? 'success' : 'error');
    };

    window.onAndroidUpdateProgress = (pct, msg, isError) => {
      const wrap = document.getElementById('update-progress-wrap');
      const bar = document.getElementById('update-progress-bar');
      const pctEl = document.getElementById('update-progress-pct');
      const labelEl = document.getElementById('update-progress-label');
      if (wrap) wrap.classList.remove('hidden');
      const safePct = Math.max(0, Math.min(100, Number(pct) || 0));
      if (bar) bar.style.width = `${safePct}%`;
      if (pctEl) pctEl.textContent = `${safePct}%`;
      if (labelEl && msg) labelEl.textContent = msg;
      if (isError) {
        showToast(msg || 'Erreur lors de la mise à jour.', 'error');
      } else if (safePct >= 100 && msg) {
        showToast(msg, 'success');
      }
    };

    if (typeof window.AndroidBridge.saveBase64File === 'function') {
      const origClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        const href = this.getAttribute('href') || this.href || '';
        const dlName = this.getAttribute('download') || 'export-labopocket';
        if (this.hasAttribute('download') && href.startsWith('blob:')) {
          fetch(href)
            .then((r) => r.blob())
            .then((blob) => {
              const reader = new FileReader();
              reader.onloadend = () => {
                const res = String(reader.result || '');
                const b64 = res.includes(',') ? res.split(',')[1] : '';
                if (b64) {
                  window.AndroidBridge.saveBase64File(dlName, blob.type || 'application/octet-stream', b64);
                }
              };
              reader.readAsDataURL(blob);
            })
            .catch(() => origClick.call(this));
          return;
        }
        if (this.hasAttribute('download') && href.startsWith('data:')) {
          const commaIdx = href.indexOf(',');
          if (commaIdx > 0) {
            const meta = href.slice(5, commaIdx);
            const mime = meta.split(';')[0] || 'application/octet-stream';
            const b64 = href.slice(commaIdx + 1);
            window.AndroidBridge.saveBase64File(dlName, mime, b64);
            return;
          }
        }
        return origClick.call(this);
      };
    }
  }

  function getInstalledAppInfo() {
    if (window.AndroidBridge && typeof window.AndroidBridge.getAppInfo === 'function') {
      try {
        const parsed = JSON.parse(window.AndroidBridge.getAppInfo());
        return {
          version: parsed.versionName || APP_VERSION,
          versionCode: Number(parsed.versionCode) || APP_VERSION_CODE,
          isAndroidApk: true
        };
      } catch (e) {
        // Fallback
      }
    }
    return {
      version: APP_VERSION,
      versionCode: APP_VERSION_CODE,
      isAndroidApk: Boolean(window.AndroidBridge)
    };
  }

  function compareSemver(a, b) {
    const pa = String(a || '0').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '0').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va > vb) return 1;
      if (va < vb) return -1;
    }
    return 0;
  }

  function renderUpdateStatusBox() {
    const box = document.getElementById('update-status-box');
    const banner = document.getElementById('update-available-banner');
    const bannerText = document.getElementById('update-banner-text');
    const btnUpdate = document.getElementById('btn-perform-update');
    const btnDlApk = document.getElementById('btn-download-apk');
    const local = getInstalledAppInfo();
    const info = state.updateInfo;

    const apkHref = (info && info.remote && info.remote.apkUrl) || DEFAULT_APK_URL;
    if (btnDlApk) btnDlApk.href = apkHref;

    const aboutLine = document.getElementById('about-version-line');
    if (aboutLine) {
      const modeLabel = local.isAndroidApk ? 'Android APK' : 'PWA Web';
      aboutLine.textContent = `Version v${local.version} (build ${local.versionCode}) • ${modeLabel}`;
    }

    if (box) {
      const modeLabel = local.isAndroidApk ? 'Application Android (APK)' : 'Application Web (PWA)';
      let html = `<strong>Version actuelle :</strong> v${esc(local.version)} (build ${local.versionCode}) — ${esc(modeLabel)}`;

      if (info && info.checkedAt) {
        if (info.error) {
          html += `<br><span style="color:var(--warn);">Vérification impossible : ${esc(info.error)}</span>`;
        } else if (info.hasUpdate && info.remote) {
          html += `<br><strong style="color:var(--ok);">Nouvelle version disponible : v${esc(info.remote.version)}</strong>`;
          if (info.remote.buildDate) html += ` (${esc(info.remote.buildDate)})`;
          if (info.remote.notes) html += `<div style="margin-top:0.25rem;font-size:0.8rem;">${esc(info.remote.notes)}</div>`;
        } else if (info.remote) {
          html += `<br><span style="color:var(--ok);font-weight:600;">Vous utilisez déjà la dernière version (v${esc(info.remote.version)}).</span>`;
        }
      } else {
        html += `<br><span style="color:var(--text-muted);">Cliquez sur « Vérifier les mises à jour » pour interroger GitHub.</span>`;
      }
      box.innerHTML = html;
    }

    if (btnUpdate) {
      if (info && info.hasUpdate) {
        btnUpdate.textContent = local.isAndroidApk
          ? `Télécharger et installer v${info.remote.version}`
          : `Mettre à jour vers v${info.remote.version}`;
      } else {
        btnUpdate.textContent = local.isAndroidApk
          ? 'Rechercher / Installer mise à jour APK'
          : 'Actualiser l’application (PWA)';
      }
    }

    if (banner && bannerText) {
      if (info && info.hasUpdate && info.remote && !state.updateBannerDismissed) {
        bannerText.innerHTML = `<strong>Mise à jour disponible : v${esc(info.remote.version)}</strong>${
          info.remote.notes ? ` — ${esc(info.remote.notes)}` : ''
        }`;
        banner.classList.remove('hidden');
      } else {
        banner.classList.add('hidden');
      }
    }
  }

  async function checkForAppUpdates({ silent = false } = {}) {
    const local = getInstalledAppInfo();
    if (!navigator.onLine) {
      state.updateInfo = { checkedAt: new Date().toISOString(), error: 'Hors-ligne' };
      renderUpdateStatusBox();
      if (!silent) showToast('Connexion Internet requise pour vérifier les mises à jour.', 'warn');
      return state.updateInfo;
    }

    try {
      const res = await fetch(`${REMOTE_VERSION_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const remote = await res.json();

      const remoteCode = Number(remote.versionCode) || 0;
      const semverNewer = compareSemver(remote.version, local.version) > 0;
      const codeNewer = remoteCode > local.versionCode;

      let swWaiting = false;
      if (!local.isAndroidApk && 'serviceWorker' in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) {
            await reg.update();
            swWaiting = Boolean(reg.waiting);
          }
        } catch (e) {
          // Ignore SW update check failure
        }
      }

      const hasUpdate = Boolean(semverNewer || codeNewer || swWaiting);
      state.updateInfo = {
        checkedAt: new Date().toISOString(),
        remote,
        hasUpdate,
        swWaiting
      };
      renderUpdateStatusBox();

      if (!silent) {
        showToast(
          hasUpdate
            ? `Mise à jour v${remote.version} disponible !`
            : `Votre application est à jour (v${local.version}).`,
          hasUpdate ? 'success' : 'info'
        );
      }
      return state.updateInfo;
    } catch (err) {
      state.updateInfo = {
        checkedAt: new Date().toISOString(),
        error: err.message || 'Serveur inaccessible'
      };
      renderUpdateStatusBox();
      if (!silent) showToast(`Erreur vérification mise à jour : ${err.message}`, 'error');
      return state.updateInfo;
    }
  }

  async function applyAppUpdate() {
    const local = getInstalledAppInfo();
    const info = state.updateInfo || (await checkForAppUpdates({ silent: false }));
    const apkUrl = (info && info.remote && info.remote.apkUrl) || DEFAULT_APK_URL;
    const versionLabel = (info && info.remote && info.remote.version) || local.version;

    if (local.isAndroidApk) {
      if (window.AndroidBridge && typeof window.AndroidBridge.downloadAndInstallApk === 'function') {
        const wrap = document.getElementById('update-progress-wrap');
        if (wrap) wrap.classList.remove('hidden');
        window.AndroidBridge.downloadAndInstallApk(apkUrl, versionLabel);
      } else {
        window.open(apkUrl, '_blank', 'noopener');
      }
      return;
    }

    if ('serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          await reg.update();
          if (reg.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            await new Promise((r) => setTimeout(r, 400));
          }
        }
      } catch (e) {
        // Continue avec rechargement
      }
    }
    showToast('Mise à jour de l’application en cours…', 'info');
    setTimeout(() => window.location.reload(), 300);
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
      box.innerHTML = `<strong>Connecté au Cloud Firebase (sans e-mail)</strong><br>
        <code>ID Délégué</code> : ${esc(status.deleguePublicId || status.delegueId)} • <code>UID Cloud</code> : ${esc(status.delegueId)} • <code>laboratoireId</code> : ${esc(status.laboratoireId)} • En attente : ${status.pendingCount}`;
    } else if (status.cloudConfigured) {
      box.innerHTML = `<strong>Firebase initialisé</strong> — Cliquez sur « Connecter au Cloud » pour synchroniser sans adresse e-mail (${status.pendingCount} élément(s) en attente).`;
    } else {
      box.innerHTML = `<strong>Mode local IndexedDB actif</strong> — Session isolée par identité (<code>${esc(status.deleguePublicId || '—')}</code>). Configurez Firebase ci-dessous si vous souhaitez la synchronisation Cloud.`;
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
    document.getElementById('btn-banner-meds-labs').addEventListener('click', () => openProfileModal('labs'));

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
    document.getElementById('btn-stock-add-med').addEventListener('click', () => openMedicationModal('new_or_edit'));
    document.getElementById('btn-add-supply').addEventListener('click', () => openMedicationModal('add_existing'));
    document.getElementById('btn-stock-dl-template').addEventListener('click', downloadLabExcelTemplate);
    document.getElementById('input-stock-import-excel').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        await importExcelForLaboratory(file, state.activeLabId, { replace: false });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('stock-lab-filter').addEventListener('change', async (e) => {
      const nextLabId = e.target.value;
      if (!nextLabId || nextLabId === state.activeLabId) return;
      await window.LaboDB.setActiveLaboratoryId(nextLabId);
      state.settingsLabId = nextLabId;
      state.distCart = [];
      state.distSelectedPractitionerId = null;
      await refreshAllData();
      const lab = state.laboratories.find((l) => l.id === nextLabId);
      showToast(`Base active basculée sur « ${lab ? lab.nom : 'Laboratoire'} » (données isolées).`, 'info');
    });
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
    document.getElementById('med-barcode').addEventListener('input', (e) => {
      updateBarcodeDuplicateSuggestion('med-barcode-suggestion', e.target.value, document.getElementById('med-labo-id')?.value, applyCatalogMatchToMedModal);
    });
    document.getElementById('med-lab-catalog-select').addEventListener('change', (e) => {
      const ref = state.activeLabCatalog.find((x) => x.id === e.target.value);
      if (ref) applyCatalogMatchToMedModal(ref);
    });
    document.getElementById('btn-delete-med-modal').addEventListener('click', async () => {
      const medId = document.getElementById('med-id').value;
      if (!medId) return;
      if (!window.confirm('Supprimer ce médicament du stock ?')) return;
      await window.LaboDB.deleteMedication(medId);
      closeModal('modal-medication');
      await refreshAllData();
      showToast('Médicament supprimé du stock.', 'info');
    });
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
        updateBarcodeDuplicateSuggestion('med-barcode-suggestion', parsed.barcode, document.getElementById('med-labo-id')?.value, applyCatalogMatchToMedModal);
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
      'report-filter-type',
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
        email: '',
        signatureBase64
      });
      await refreshAllData();
      closeModal('modal-profile');
      showToast('Profil délégué et signature enregistrés.', 'success');
    });

    // Firebase Auth sans e-mail & Sync
    async function connectFirebaseWithoutEmail() {
      try {
        const rawJson = document.getElementById('fb-config-json').value.trim();
        const labId = document.getElementById('fb-lab-id').value.trim();

        if (rawJson) {
          const parsedCfg = JSON.parse(rawJson);
          await window.LaboDB.configureFirebase(parsedCfg, labId, true);
        }
        await window.LaboDB.signInAnonymouslyFirebase();
        showToast('Connexion Cloud sans e-mail réussie et données synchronisées.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    }

    document.getElementById('btn-fb-save-connect').addEventListener('click', connectFirebaseWithoutEmail);
    document.getElementById('btn-fb-sync-now').addEventListener('click', async () => {
      try {
        await window.LaboDB.enqueueAllLocalRecords();
        const res = await window.LaboDB.syncSharedAndQueue();
        await refreshAllData();
        showToast(`Synchronisation terminée (${res.synced} envoyé(s)).`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('btn-fb-signout').addEventListener('click', async () => {
      await window.LaboDB.signOutFirebase();
      showToast('Déconnecté de Firebase Cloud.', 'info');
    });

    document.getElementById('btn-request-license-sms')?.addEventListener('click', () => {
      requestNewLicenseBySms({ isExpired: false });
    });

    document.getElementById('btn-about-request-sms')?.addEventListener('click', () => {
      requestNewLicenseBySms({ isExpired: false });
    });

    document.getElementById('btn-revoke-license').addEventListener('click', async () => {
      if (!window.confirm('Déconnecter la licence actuelle de cet appareil ? (La base locale de ce délégué reste isolée et conservée.)')) {
        return;
      }
      await forceLogoutToLicenseGate({ showExpiredBanner: false });
    });

    // Réinitialisation base locale
    document.getElementById('btn-demo-clear-all').addEventListener('click', async () => {
      if (!window.confirm('Confirmer la suppression de toutes les données locales ?')) return;
      await window.LaboDB.clearAllData();
      state.distCart = [];
      state.distSelectedPractitionerId = null;
      await refreshAllData();
      closeModal('modal-profile');
      showToast('Base locale réinitialisée.', 'info');
    });

    // Réglages — Laboratoires & Base Médicaments par Labo
    document.getElementById('settings-lab-select').addEventListener('change', async (e) => {
      state.settingsLabId = e.target.value;
      state.labCatalog = state.settingsLabId ? await window.LaboDB.getLabCatalog(state.settingsLabId) : [];
      renderSettingsLabsTab();
    });

    document.getElementById('btn-create-lab').addEventListener('click', async () => {
      const inp = document.getElementById('settings-new-lab-name');
      try {
        const created = await window.LaboDB.saveLaboratory({ nom: inp.value });
        inp.value = '';
        state.settingsLabId = created.id;
        await refreshAllData();
        showToast(`Laboratoire « ${created.nom} » créé.`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('btn-set-active-lab').addEventListener('click', async () => {
      if (!state.settingsLabId) return;
      await window.LaboDB.setActiveLaboratoryId(state.settingsLabId);
      state.distCart = [];
      state.distSelectedPractitionerId = null;
      await refreshAllData();
      showToast('Laboratoire actif mis à jour (base strictement isolée).', 'success');
    });

    document.getElementById('btn-delete-lab').addEventListener('click', async () => {
      if (!state.settingsLabId) return;
      if (!window.confirm('Supprimer ce laboratoire et son catalogue de référence ?')) return;
      await window.LaboDB.deleteLaboratory(state.settingsLabId);
      state.settingsLabId = '';
      await refreshAllData();
      showToast('Laboratoire supprimé.', 'info');
    });

    document.getElementById('labmed-barcode').addEventListener('input', (e) => {
      updateBarcodeDuplicateSuggestion('labmed-barcode-suggestion', e.target.value, state.settingsLabId, (match) => {
        closeModal('modal-profile');
        openMedicationModal('new_or_edit', '');
        applyCatalogMatchToMedModal(match);
      });
    });

    document.getElementById('btn-scan-labmed-form').addEventListener('click', () => {
      window.LaboScanner.open((parsed) => {
        document.getElementById('labmed-barcode').value = parsed.barcode;
        if (parsed.lot) document.getElementById('labmed-lot').value = parsed.lot;
        if (parsed.expiry) document.getElementById('labmed-expiry').value = parsed.expiry;
        updateBarcodeDuplicateSuggestion('labmed-barcode-suggestion', parsed.barcode, state.settingsLabId, (match) => {
          closeModal('modal-profile');
          openMedicationModal('new_or_edit', '');
          applyCatalogMatchToMedModal(match);
        });
        showToast(`Code scanné : ${parsed.barcode}`, 'success');
      }, 'Scanner le médicament du laboratoire');
    });

    document.getElementById('form-add-lab-med').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        if (!state.settingsLabId) throw new Error('Créez ou sélectionnez d’abord un laboratoire.');
        const rawQty = document.getElementById('labmed-qty').value;
        const barcodeVal = document.getElementById('labmed-barcode').value;
        const matches = await window.LaboDB.findCatalogDuplicatesByBarcode(barcodeVal, state.settingsLabId);
        let reuseId = undefined;
        if (matches.length > 0) {
          const existing = matches[0];
          const okReuse = window.confirm(
            `Ce code à barres existe déjà dans la base commune du laboratoire (« ${existing.nomCommercial} »).\nVoulez-vous utiliser cette fiche commune pour ajouter votre lot personnel ?`
          );
          if (!okReuse) return;
          reuseId = existing.id;
        }
        await window.LaboDB.saveLabCatalogItem({
          id: reuseId,
          laboId: state.settingsLabId,
          nomCommercial: reuseId ? matches[0].nomCommercial : document.getElementById('labmed-nom').value,
          dci: reuseId ? matches[0].dci : document.getElementById('labmed-dci').value,
          dosage: reuseId ? matches[0].dosage : document.getElementById('labmed-dosage').value,
          formeGalenique: reuseId ? matches[0].formeGalenique : (document.getElementById('labmed-forme').value || 'Comprimé'),
          conditionnement: reuseId ? matches[0].conditionnement : document.getElementById('labmed-cond').value,
          datePeremption: document.getElementById('labmed-expiry').value,
          numeroLot: document.getElementById('labmed-lot').value,
          codeBarre: barcodeVal,
          quantite: normalizeOptionalQty(rawQty)
        });
        e.target.reset();
        document.getElementById('labmed-forme').value = 'Comprimé';
        document.getElementById('labmed-barcode-suggestion')?.classList.add('hidden');
        await refreshAllData();
        showToast(
          reuseId
            ? 'Lot personnel ajouté à la fiche commune existante.'
            : 'Médicament partagé dans le catalogue du laboratoire et lot personnel ajouté.',
          'success'
        );
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('settings-lab-catalog-list').addEventListener('click', async (e) => {
      const toStockBtn = e.target.closest('[data-labmed-to-stock]');
      const delBtn = e.target.closest('[data-labmed-del]');
      if (toStockBtn) {
        const item = state.labCatalog.find((x) => x.id === toStockBtn.dataset.labmedToStock);
        if (!item) return;
        closeModal('modal-profile');
        openMedicationModal('new_or_edit', '');
        if (item.laboId) document.getElementById('med-labo-id').value = item.laboId;
        document.getElementById('med-nom').value = item.nomCommercial;
        document.getElementById('med-dci').value = item.dci || '';
        document.getElementById('med-dosage').value = item.dosage || '';
        if (item.formeGalenique) document.getElementById('med-forme').value = item.formeGalenique;
        document.getElementById('med-cond').value = item.conditionnement || '';
        document.getElementById('med-barcode').value = item.codeBarre || '';
        document.getElementById('med-lot').value = item.numeroLot || '';
        document.getElementById('med-expiry').value = item.datePeremption || '';
        document.getElementById('med-threshold').value = item.seuilAlerteStock || 10;
        if (item.quantite !== null && item.quantite !== undefined) {
          document.getElementById('med-qty').value = item.quantite;
        }
        document.getElementById('med-lot').focus();
      } else if (delBtn) {
        await window.LaboDB.deleteLabCatalogItem(delBtn.dataset.labmedDel);
        await refreshAllData();
        showToast('Référence retirée du catalogue laboratoire.', 'info');
      }
    });

    document.getElementById('btn-dl-lab-template').addEventListener('click', downloadLabExcelTemplate);

    document.getElementById('btn-export-lab-meds').addEventListener('click', () => {
      if (typeof XLSX === 'undefined') {
        showToast('SheetJS indisponible hors-ligne.', 'error');
        return;
      }
      const lab = state.laboratories.find((l) => l.id === state.settingsLabId);
      const rows = state.labCatalog.map((m) => ({
        'Nom du médicament': m.nomCommercial,
        DCI: m.dci,
        Dosage: m.dosage,
        'Forme galénique': m.formeGalenique,
        'Boîte / Flacon (Conditionnement)': m.conditionnement,
        'Date de péremption': m.datePeremption,
        'Numéro du lot': m.numeroLot,
        'Code QR / Code-barres': m.codeBarre,
        Quantité: m.quantite ?? ''
      }));
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Medicaments');
      XLSX.writeFile(wb, `Base_Medicaments_${(lab?.nom || 'Labo').replace(/\W+/g, '_')}.xlsx`);
    });

    document.getElementById('input-import-lab-meds').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        if (!state.settingsLabId) throw new Error('Sélectionnez ou créez d’abord un laboratoire.');
        const replace = Boolean(document.getElementById('chk-replace-lab-meds')?.checked);
        await importExcelForLaboratory(file, state.settingsLabId, { replace });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Réglages — Base Praticiens (Médecins, Pharmaciens, Dentistes)
    document.getElementById('btn-dl-prac-template').addEventListener('click', () => {
      if (typeof XLSX === 'undefined') {
        showToast('SheetJS indisponible hors-ligne.', 'error');
        return;
      }
      const ws = XLSX.utils.aoa_to_sheet([
        ['Titre', 'Nom Complet', 'Profession', 'Spécialité', 'Lieu d\'exercice', 'Téléphone', 'Notes'],
        ['Dr.', 'Salah Mansour', 'Médecin', 'Cardiologue', 'Cabinet El Manar — Tunis', '+216 71 000 111', ''],
        ['Pharm.', 'Amel Tounsi', 'Pharmacien', 'Officine', 'Pharmacie Centrale — Sfax', '+216 74 000 222', ''],
        ['Dr.', 'Rami Haddad', 'Dentiste', 'Chirurgien-dentiste', 'Clinique Dentaire — Sousse', '+216 73 000 333', '']
      ]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Praticiens');
      XLSX.writeFile(wb, 'Modele_Base_Praticiens.xlsx');
    });

    document.getElementById('btn-export-prac-excel').addEventListener('click', () => {
      if (typeof XLSX === 'undefined') {
        showToast('SheetJS indisponible hors-ligne.', 'error');
        return;
      }
      const rows = state.practitioners.map((p) => ({
        Titre: p.titre,
        'Nom Complet': p.nomComplet,
        Profession: p.profession,
        Spécialité: p.specialite,
        "Lieu d'exercice": p.lieuExercice,
        Téléphone: p.telephone,
        Notes: p.notes
      }));
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Praticiens');
      XLSX.writeFile(wb, `Base_Praticiens_${todayInputValue()}.xlsx`);
    });

    document.getElementById('input-import-practitioners').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const rawRows = await parseSpreadsheetOrJsonFile(file);
        const replace = document.getElementById('chk-replace-practitioners').checked;
        const mapped = rawRows.map((r) => ({
          titre: pickCol(r, ['titre', 'civilite']),
          nomComplet: pickCol(r, ['nom complet', 'nom', 'praticien', 'docteur']),
          profession: pickCol(r, ['profession', 'categorie', 'type']) || 'Médecin',
          specialite: pickCol(r, ['specialite', 'discipline']),
          lieuExercice: pickCol(r, ['lieu', 'adresse', 'etablissement', 'cabinet', 'ville']),
          telephone: pickCol(r, ['telephone', 'tel', 'gsm', 'mobile']),
          notes: pickCol(r, ['note', 'remarque', 'commentaire'])
        }));
        const res = await window.LaboDB.importPractitioners(mapped, { replace });
        await refreshAllData();
        showToast(`Base praticiens importée : ${res.imported} ajouté(s), ${res.updated} mis à jour.`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('btn-add-prac-from-settings').addEventListener('click', () => {
      closeModal('modal-profile');
      openPractitionerModal('', false);
    });

    document.getElementById('settings-practitioners-list').addEventListener('click', async (e) => {
      const delBtn = e.target.closest('[data-settings-prac-del]');
      if (!delBtn) return;
      await window.LaboDB.deletePractitioner(delBtn.dataset.settingsPracDel);
      await refreshAllData();
      showToast('Praticien supprimé de l’annuaire.', 'info');
    });

    // Réglages — Sauvegarde Locale (Dossier) & Restauration
    document.getElementById('btn-choose-backup-dir').addEventListener('click', async () => {
      try {
        const res = await window.LaboDB.chooseBackupDirectory();
        await renderSettingsBackupTab();
        showToast(`Dossier « ${res.dirName} » configuré et sauvegardé (${res.filename}).`, 'success');
      } catch (err) {
        showToast(err.message, 'warn');
      }
    });

    document.getElementById('btn-backup-now').addEventListener('click', async () => {
      try {
        const res = await window.LaboDB.runLocalBackup({ auto: false });
        await renderSettingsBackupTab();
        showToast(
          res.writtenToFolder
            ? `Sauvegarde enregistrée dans « ${res.dirName} » (${res.filename}).`
            : `Instantané local enregistré (${res.filename}).`,
          'success'
        );
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('btn-download-backup-json').addEventListener('click', async () => {
      const content = await window.LaboDB.exportFullBackupJson();
      const stamp = todayInputValue().replace(/-/g, '');
      downloadTextFile(`LaboPocket_Sauvegarde_${stamp}.json`, content);
      showToast('Fichier de sauvegarde JSON téléchargé.', 'success');
    });

    document.getElementById('btn-clear-backup-dir').addEventListener('click', async () => {
      await window.LaboDB.clearBackupDirectory();
      await renderSettingsBackupTab();
      showToast('Dossier local détaché.', 'info');
    });

    document.getElementById('chk-auto-backup').addEventListener('change', async (e) => {
      await window.LaboDB.setAutoBackupEnabled(e.target.checked);
      showToast(
        e.target.checked
          ? 'Sauvegarde automatique activée après chaque mouvement.'
          : 'Sauvegarde automatique désactivée.',
        'info'
      );
    });

    document.getElementById('input-restore-backup-json').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const merge = document.getElementById('chk-restore-merge').checked;
        const stats = await window.LaboDB.importFullBackupJson(text, { merge });
        await refreshAllData();
        showToast(
          `Restauration réussie : ${stats.medications} produit(s), ${stats.practitioners} praticien(s), ${stats.movements} mouvement(s).`,
          'success'
        );
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('backup-list-container').addEventListener('click', async (e) => {
      const restoreFolder = e.target.closest('[data-restore-folder-file]');
      const restoreInternal = e.target.closest('[data-restore-internal-bkp]');
      const dlInternal = e.target.closest('[data-download-internal-bkp]');

      try {
        if (restoreFolder) {
          const fname = restoreFolder.dataset.restoreFolderFile;
          if (!window.confirm(`Restaurer la base depuis « ${fname} » ?`)) return;
          const stats = await window.LaboDB.restoreFromFolderFile(fname);
          await refreshAllData();
          showToast(`Restauration depuis dossier réussie (${stats.medications} produit(s)).`, 'success');
        } else if (restoreInternal) {
          const id = restoreInternal.dataset.restoreInternalBkp;
          if (!window.confirm('Restaurer la base depuis cet instantané ?')) return;
          const stats = await window.LaboDB.restoreFromInternalBackup(id);
          await refreshAllData();
          showToast(`Restauration réussie (${stats.medications} produit(s), ${stats.practitioners} praticien(s)).`, 'success');
        } else if (dlInternal) {
          const snap = await window.LaboDB.getById(window.LABO_STORES.LOCAL_BACKUPS, dlInternal.dataset.downloadInternalBkp);
          if (snap) downloadTextFile(snap.filename, snap.content);
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('dash-recent-movements').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-transfer-mov]');
      if (!btn) return;
      const mov = state.movements.find((m) => m.id === btn.dataset.transferMov);
      if (mov) openRemiseTransferModal(mov);
    });

    document.getElementById('report-table-body').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-transfer-mov]');
      if (!btn) return;
      const mov = state.movements.find((m) => m.id === btn.dataset.transferMov);
      if (mov) openRemiseTransferModal(mov);
    });

    document.getElementById('btn-close-remise-transfer').addEventListener('click', closeRemiseTransferModal);
    document.getElementById('btn-done-remise-transfer').addEventListener('click', closeRemiseTransferModal);
    document.getElementById('btn-copy-remise-payload').addEventListener('click', async () => {
      if (!state.lastRemisePayload) return;
      try {
        await navigator.clipboard.writeText(state.lastRemisePayload);
        showToast('Code de remise copié.', 'success');
      } catch (e) {
        showToast('Copie non autorisée sur ce navigateur.', 'warn');
      }
    });

    document.getElementById('btn-check-updates').addEventListener('click', () => checkForAppUpdates({ silent: false }));
    document.getElementById('btn-perform-update').addEventListener('click', applyAppUpdate);
    document.getElementById('btn-apply-update-banner').addEventListener('click', applyAppUpdate);
    document.getElementById('btn-dismiss-update-banner').addEventListener('click', () => {
      state.updateBannerDismissed = true;
      document.getElementById('update-available-banner').classList.add('hidden');
    });

    // Dossier de sauvegarde au premier lancement
    document.getElementById('btn-choose-first-backup')?.addEventListener('click', async () => {
      try {
        const res = await window.LaboDB.chooseBackupDirectory();
        closeModal('modal-first-backup');
        showToast(`Dossier « ${res.dirName} » configuré (sauvegarde auto activée).`, 'success');
      } catch (err) {
        showToast(err.message, 'warn');
      }
    });
    ['btn-later-first-backup', 'btn-skip-first-backup'].forEach((id) => {
      document.getElementById(id)?.addEventListener('click', async () => {
        await window.LaboDB.markBackupPromptSeen();
        closeModal('modal-first-backup');
      });
    });

    // Fusion obligatoire des doublons de code à barres
    document.getElementById('dup-compare-grid')?.addEventListener('click', (e) => {
      const card = e.target.closest('[data-dup-keep-id]');
      if (!card) return;
      state.selectedDupKeepId = card.dataset.dupKeepId;
      document.querySelectorAll('#dup-compare-grid .dup-card').forEach((el) => {
        el.classList.toggle('selected', el.dataset.dupKeepId === state.selectedDupKeepId);
      });
    });
    document.getElementById('btn-confirm-dup-merge')?.addEventListener('click', confirmCurrentDuplicateMerge);
  }

  function applyCatalogMatchToMedModal(ref) {
    if (!ref) return;
    state.pendingRefId = ref.id;
    if (ref.laboId) document.getElementById('med-labo-id').value = ref.laboId;
    document.getElementById('med-nom').value = ref.nomCommercial || '';
    document.getElementById('med-dci').value = ref.dci || '';
    document.getElementById('med-dosage').value = ref.dosage || '';
    if (ref.formeGalenique) document.getElementById('med-forme').value = ref.formeGalenique;
    document.getElementById('med-cond').value = ref.conditionnement || '';
    document.getElementById('med-barcode').value = ref.codeBarre || '';
    document.getElementById('med-threshold').value = ref.seuilAlerteStock || 10;
    document.getElementById('med-barcode-suggestion')?.classList.add('hidden');
    document.getElementById('med-lot').focus();
    showToast(`Fiche « ${ref.nomCommercial} » reprise — saisissez votre lot et quantité.`, 'info');
  }

  async function updateBarcodeDuplicateSuggestion(boxId, code, laboId, onUseMatch) {
    const box = document.getElementById(boxId);
    if (!box) return;
    const norm = window.LaboDB.normalizeBarcode(code);
    if (!norm || norm.length < 4) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    const matches = await window.LaboDB.findCatalogDuplicatesByBarcode(code, laboId || null);
    const filtered = matches.filter((m) => m.id !== state.pendingRefId);
    if (filtered.length === 0) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    const hit = filtered[0];
    box.innerHTML = `
      <div>
        <strong>Déjà enregistré dans le labo :</strong> ${esc(formatMedTitle(hit))}
        ${hit.dci ? `<span class="compact-item-sub">(${esc(hit.dci)})</span>` : ''}
      </div>
      <button type="button" class="btn btn-gold btn-xs">Utiliser cette fiche</button>
    `;
    box.classList.remove('hidden');
    box.querySelector('button').addEventListener('click', () => onUseMatch(hit));
  }

  function handleDuplicateConflicts(conflicts) {
    if (!Array.isArray(conflicts) || conflicts.length === 0) return;
    state.pendingDuplicateConflicts = conflicts;
    showNextDuplicateConflictModal();
  }

  function showNextDuplicateConflictModal() {
    if (!state.pendingDuplicateConflicts || state.pendingDuplicateConflicts.length === 0) {
      closeModal('modal-duplicate-merge');
      return;
    }
    const conflict = state.pendingDuplicateConflicts[0];
    if (!conflict || !conflict.items || conflict.items.length < 2) {
      state.pendingDuplicateConflicts.shift();
      return showNextDuplicateConflictModal();
    }

    const first = conflict.items[0];
    const second = conflict.items[1];
    state.selectedDupKeepId = first.id;

    const banner = document.getElementById('dup-conflict-banner');
    const grid = document.getElementById('dup-compare-grid');
    if (banner) {
      banner.innerHTML = `<strong>Doublon détecté pour le code-barres <code>${esc(conflict.normalizedBarcode)}</code></strong><br>Sélectionnez la fiche principale à conserver pour fusionner les deux fiches.`;
    }
    if (grid) {
      grid.innerHTML = [first, second]
        .map((item, idx) => {
          const originLbl = item._fromServer ? 'Base Labo (Serveur)' : idx === 0 ? 'Fiche 1' : 'Ajout hors-ligne';
          return `
          <div class="dup-card ${idx === 0 ? 'selected' : ''}" data-dup-keep-id="${esc(item.id)}">
            <span class="dup-card-badge">${esc(originLbl)}</span>
            <div class="compact-item-title">${esc(formatMedTitle(item))}</div>
            <div class="compact-item-sub">${esc([item.dci, item.formeGalenique, item.conditionnement].filter(Boolean).join(' • ') || '—')}</div>
            <div class="compact-item-sub" style="margin-top:0.25rem;">Code : <code>${esc(item.codeBarre || '')}</code></div>
          </div>`;
        })
        .join('');
    }
    openModal('modal-duplicate-merge');
  }

  async function confirmCurrentDuplicateMerge() {
    const conflict = state.pendingDuplicateConflicts[0];
    if (!conflict || conflict.items.length < 2) {
      closeModal('modal-duplicate-merge');
      return;
    }
    const keepId = state.selectedDupKeepId || conflict.items[0].id;
    const removeItem = conflict.items.find((x) => x.id !== keepId) || conflict.items[1];
    try {
      await window.LaboDB.mergeCatalogDuplicates({
        keepId,
        removeId: removeItem.id
      });
      state.pendingDuplicateConflicts.shift();
      await refreshAllData();
      showToast('Doublon fusionné avec succès.', 'success');
      showNextDuplicateConflictModal();
    } catch (err) {
      showToast(err.message, 'error');
    }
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

  async function requestNewLicenseBySms({ isExpired = false } = {}) {
    const lic = state.activeLicense;
    const last = window.LaboLicense.getLastIdentity();
    const labInput = document.getElementById('lic-labo')?.value?.trim();
    const delInput = document.getElementById('lic-delegate')?.value?.trim();
    const orderInput = document.getElementById('lic-order')?.value?.trim();
    const telInput = document.getElementById('lic-phone')?.value?.trim();

    const params = {
      laboratoireNom: lic?.laboratoireNom || labInput || last?.laboratoireNom || state.profile?.laboratoireNom || '',
      delegueNom: lic?.delegueNom || delInput || last?.delegueNom || state.profile?.nomComplet || '',
      orderNumber: lic?.orderNumber || orderInput || last?.orderNumber || state.profile?.matricule || '',
      delegueId: lic?.delegueId || last?.delegueId || '',
      telephone: lic?.telephone || telInput || last?.telephone || state.profile?.telephone || '',
      licenseKey: lic?.licenseKey || last?.licenseKey || '',
      expiresAt: lic?.expiresAt || lic?.expiryDate || last?.expiresAt || '',
      isExpired
    };

    const msg = window.LaboLicense.buildLicenseSmsMessage(params);
    const smsUri = window.LaboLicense.buildSmsUri(params);

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(msg).catch(() => {});
      }
    } catch (e) {}

    try {
      window.location.href = smsUri;
    } catch (e) {
      showToast(`Envoyez ce SMS au ${window.LaboLicense.EDITOR_SMS_PHONE} (copié).`, 'info');
    }
  }

  async function forceLogoutToLicenseGate({ showExpiredBanner = false, title = '', reason = '' } = {}) {
    if (state.activeLicense) {
      window.LaboLicense.saveLastIdentity({
        ...state.activeLicense,
        reason: showExpiredBanner ? (reason || 'expired') : ''
      });
    }
    await window.LaboDB.closeSession();
    await window.LaboLicense.clearLicense();
    state.activeLicense = null;
    state.profile = null;
    state.medications = [];
    state.practitioners = [];
    state.movements = [];
    state.laboratories = [];
    state.activeLabId = '';
    state.settingsLabId = '';
    state.labCatalog = [];
    state.activeLabCatalog = [];
    state.distCart = [];
    state.distSelectedPractitionerId = null;
    state.lastReportData = null;

    closeModal('modal-profile');
    closeModal('modal-first-backup');
    closeModal('modal-duplicate-merge');
    closeModal('modal-remise-transfer');
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('license-gate').classList.remove('hidden');

    prefillLicenseGateFromLastIdentity({ showExpiredBanner, title, reason });
  }

  function prefillLicenseGateFromLastIdentity({ showExpiredBanner = false, title = '', reason = '' } = {}) {
    const last = window.LaboLicense.getLastIdentity();
    if (last) {
      if (last.laboratoireNom) document.getElementById('lic-labo').value = last.laboratoireNom;
      if (last.delegueNom) document.getElementById('lic-delegate').value = last.delegueNom;
      if (last.orderNumber) document.getElementById('lic-order').value = last.orderNumber;
      if (last.telephone) document.getElementById('lic-phone').value = last.telephone;
    }
    document.getElementById('lic-key').value = '';
    const errBox = document.getElementById('lic-error-msg');
    if (errBox) {
      errBox.classList.add('hidden');
      errBox.textContent = '';
    }
    const banner = document.getElementById('lic-expired-banner');
    if (banner) {
      if (showExpiredBanner) {
        if (title) document.getElementById('lic-expired-title').textContent = title;
        if (reason) document.getElementById('lic-expired-desc').textContent = `${reason} Envoyez un SMS au +216 53 573 117 pour obtenir une nouvelle clé de licence.`;
        banner.classList.remove('hidden');
      } else {
        banner.classList.add('hidden');
      }
    }
  }

  async function verifyActiveLicenseIntegrity() {
    if (!state.activeLicense) return true;
    const res = await window.LaboLicense.checkActiveLicenseRemote(state.activeLicense);
    if (!res.ok) {
      await forceLogoutToLicenseGate({
        showExpiredBanner: true,
        title: res.revoked ? 'Licence révoquée par l’éditeur' : 'Période gratuite / licence expirée',
        reason: res.reason
      });
      showToast(res.reason || 'Licence expirée ou révoquée.', 'error');
      return false;
    }
    if (res.license) {
      state.activeLicense = res.license;
    }
    return true;
  }

  function bindLicenseForm() {
    const form = document.getElementById('form-license-activation');
    const trialBtn = document.getElementById('btn-activate-trial');
    const expiredSmsBtn = document.getElementById('btn-lic-expired-sms');
    const errBox = document.getElementById('lic-error-msg');
    if (!form) return;

    if (expiredSmsBtn) {
      expiredSmsBtn.addEventListener('click', () => requestNewLicenseBySms({ isExpired: true }));
    }

    async function completeActivation(license, successMsg) {
      await window.LaboLicense.saveLicense(license);
      state.activeLicense = license;
      await window.LaboDB.initForLicense(license);
      state.distCart = [];
      state.distSelectedPractitionerId = null;
      state.settingsLabId = '';
      await unlockAndStartApp();
      showToast(successMsg, 'success');
    }

    if (trialBtn) {
      trialBtn.addEventListener('click', async () => {
        errBox.classList.add('hidden');
        errBox.textContent = '';
        trialBtn.disabled = true;
        try {
          const labName = document.getElementById('lic-labo').value;
          const delegateName = document.getElementById('lic-delegate').value;
          const orderNumber = document.getElementById('lic-order').value;
          const phone = document.getElementById('lic-phone').value;
          const check = await window.LaboLicense.activateFreeTrial(labName, delegateName, orderNumber, phone);
          if (!check.valid) {
            errBox.textContent = check.reason;
            errBox.classList.remove('hidden');
            if (check.expired || check.revoked) {
              prefillLicenseGateFromLastIdentity({
                showExpiredBanner: true,
                title: check.revoked ? 'Licence révoquée par l’éditeur' : 'Période gratuite de 3 mois terminée',
                reason: check.reason
              });
              errBox.textContent = check.reason;
              errBox.classList.remove('hidden');
            }
            return;
          }
          const expFr = window.LaboLicense.formatExpiryFr(check.license.expiresAt);
          await completeActivation(
            check.license,
            `Accès gratuit 3 mois activé jusqu’au ${expFr} (ID : ${check.license.delegueId}).`
          );
        } catch (err) {
          errBox.textContent = err.message || 'Erreur lors de l’activation de l’essai gratuit.';
          errBox.classList.remove('hidden');
        } finally {
          trialBtn.disabled = false;
        }
      });
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.classList.add('hidden');
      errBox.textContent = '';

      try {
        const labName = document.getElementById('lic-labo').value;
        const delegateName = document.getElementById('lic-delegate').value;
        const orderNumber = document.getElementById('lic-order').value;
        const phone = document.getElementById('lic-phone').value;
        const key = document.getElementById('lic-key').value;

        if (!String(key || '').trim()) {
          errBox.textContent = 'Saisissez votre clé de licence ou cliquez sur « Activer l’accès gratuit (3 mois) ».';
          errBox.classList.remove('hidden');
          return;
        }

        const check = await window.LaboLicense.verifyLicense(labName, delegateName, key, {
          checkRemote: true,
          phone,
          orderNumber
        });
        if (!check.valid) {
          errBox.textContent = check.reason;
          errBox.classList.remove('hidden');
          if (check.expired || check.revoked) {
            document.getElementById('lic-expired-banner')?.classList.remove('hidden');
          }
          return;
        }

        await completeActivation(check.license, 'Licence activée avec succès ! Session et base de données isolées prêtes.');
      } catch (err) {
        console.error('Erreur activation licence:', err);
        errBox.textContent = err.message || 'Erreur lors de l’activation de la licence.';
        errBox.classList.remove('hidden');
      }
    });
  }

  let _licenseTimerBound = false;

  async function unlockAndStartApp() {
    document.getElementById('license-gate').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');

    if (state.activeLicense && window.LaboDB.tenantId === '') {
      await window.LaboDB.initForLicense(state.activeLicense);
    }

    await refreshAllData();
    updateSyncPill(await window.LaboDB.getSyncStatus());

    const hash = window.location.hash.replace('#', '');
    if (['dashboard', 'stock', 'distribution', 'practitioners', 'reports'].includes(hash)) {
      switchView(hash);
    }

    if (!_licenseTimerBound) {
      _licenseTimerBound = true;
      window.addEventListener('online', () => {
        if (state.activeLicense) verifyActiveLicenseIntegrity();
      });
      setInterval(() => {
        if (state.activeLicense) verifyActiveLicenseIntegrity();
      }, 5 * 60 * 1000);
    }

    setTimeout(async () => {
      const stillValid = await verifyActiveLicenseIntegrity();
      if (!stillValid) return;
      if (navigator.onLine) {
        checkForAppUpdates({ silent: true });
        await window.LaboDB.syncSharedAndQueue();
      }
      const conflicts = await window.LaboDB.getAllDuplicateBarcodeGroups();
      if (conflicts.length > 0) {
        handleDuplicateConflicts(conflicts);
      } else if (await window.LaboDB.needsFirstBackupFolderPrompt()) {
        openModal('modal-first-backup');
      }
    }, 1500);
  }

  // ==================== DÉMARRAGE ====================

  async function bootstrap() {
    try {
      setupAndroidBridge();
      if ('serviceWorker' in navigator && !window.AndroidBridge) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      }
      setupPWAInstall();

      await window.LaboDB.init();
      window.LaboDB.onSyncStatusChange(updateSyncPill);
      window.LaboDB.onDuplicateConflicts(handleDuplicateConflicts);

      initReportControls();
      initSignaturePad();
      bindEvents();
      bindLicenseForm();

      const savedLicense = await window.LaboLicense.getSavedLicense();
      if (!savedLicense) {
        document.getElementById('app-shell').classList.add('hidden');
        document.getElementById('license-gate').classList.remove('hidden');
        const last = window.LaboLicense.getLastIdentity();
        prefillLicenseGateFromLastIdentity({
          showExpiredBanner: Boolean(last && (last.reason === 'expired' || last.reason === 'revoked')),
          title: last?.reason === 'revoked' ? 'Licence révoquée par l’éditeur' : 'Période gratuite expirée'
        });
        return;
      }

      if (window.LaboLicense.isLicenseExpired(savedLicense)) {
        state.activeLicense = savedLicense;
        await forceLogoutToLicenseGate({
          showExpiredBanner: true,
          title: savedLicense.status === 'revoked' ? 'Licence révoquée par l’éditeur' : 'Période gratuite de 3 mois expirée',
          reason: `Échéance atteinte le ${window.LaboLicense.formatExpiryFr(savedLicense.expiresAt || savedLicense.expiryDate)}.`
        });
        return;
      }

      state.activeLicense = savedLicense;
      await unlockAndStartApp();
    } catch (err) {
      console.error('Erreur initialisation LaboPocket Pro:', err);
      showToast(`Erreur d'initialisation : ${err.message}`, 'error');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
