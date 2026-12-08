/**
 * LaboPocket Pro — Couche Données Offline-First (IndexedDB + Sync Firebase Cloud Firestore)
 * Gère les 4 collections métier :
 *  1. profil_delegue
 *  2. catalogue_medicaments
 *  3. annuaire_praticiens
 *  4. mouvements_stock
 */

const DB_NAME = 'LaboPocketProDB';
const DB_VERSION = 2;

const STORES = {
  PROFILE: 'profil_delegue',
  MEDICATIONS: 'catalogue_medicaments',
  PRACTITIONERS: 'annuaire_praticiens',
  MOVEMENTS: 'mouvements_stock',
  LABS: 'laboratoires',
  LAB_CATALOG: 'referentiel_medicaments',
  LOCAL_BACKUPS: 'local_backups',
  SYNC_QUEUE: 'sync_queue',
  META: 'app_meta'
};

const DEFAULT_PROFILE = {
  id: 'default_delegate',
  nomComplet: 'Délégué Médical',
  matricule: 'DLG-001',
  laboratoireNom: 'Laboratoire Pharmaceutique',
  zoneGeographique: 'Secteur Principal',
  telephone: '',
  email: '',
  signatureBase64: ''
};

class LaboDB {
  constructor() {
    this.db = null;
    this.fbApp = null;
    this.fbAuth = null;
    this.fbFirestore = null;
    this.currentUser = null;
    this.laboratoireId = localStorage.getItem('lp_lab_id') || 'labo-default';
    this.syncListeners = [];
    this.isSyncing = false;
  }

  /**
   * Initialise IndexedDB et tente d'initialiser Firebase si configuré.
   */
  async init() {
    await this._openIndexedDB();
    await this._ensureDefaultProfile();
    await this._initFirebaseFromMeta();

    window.addEventListener('online', () => {
      this._notifySyncChange();
      this.flushSyncQueue();
    });
    window.addEventListener('offline', () => {
      this._notifySyncChange();
    });
  }

  _openIndexedDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        if (!db.objectStoreNames.contains(STORES.PROFILE)) {
          db.createObjectStore(STORES.PROFILE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.MEDICATIONS)) {
          const medStore = db.createObjectStore(STORES.MEDICATIONS, { keyPath: 'id' });
          medStore.createIndex('codeBarre', 'codeBarre', { unique: false });
          medStore.createIndex('nomCommercial', 'nomCommercial', { unique: false });
          medStore.createIndex('datePeremption', 'datePeremption', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.PRACTITIONERS)) {
          const pracStore = db.createObjectStore(STORES.PRACTITIONERS, { keyPath: 'id' });
          pracStore.createIndex('profession', 'profession', { unique: false });
          pracStore.createIndex('nomComplet', 'nomComplet', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.MOVEMENTS)) {
          const movStore = db.createObjectStore(STORES.MOVEMENTS, { keyPath: 'id' });
          movStore.createIndex('dateHeure', 'dateHeure', { unique: false });
          movStore.createIndex('typeMouvement', 'typeMouvement', { unique: false });
          movStore.createIndex('medicamentId', 'medicamentId', { unique: false });
          movStore.createIndex('praticienId', 'praticienId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.SYNC_QUEUE)) {
          db.createObjectStore(STORES.SYNC_QUEUE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.META)) {
          db.createObjectStore(STORES.META, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORES.LABS)) {
          db.createObjectStore(STORES.LABS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.LAB_CATALOG)) {
          const refStore = db.createObjectStore(STORES.LAB_CATALOG, { keyPath: 'id' });
          refStore.createIndex('laboId', 'laboId', { unique: false });
          refStore.createIndex('codeBarre', 'codeBarre', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.LOCAL_BACKUPS)) {
          const bkpStore = db.createObjectStore(STORES.LOCAL_BACKUPS, { keyPath: 'id' });
          bkpStore.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };

      request.onsuccess = () => {
        this.db = request.result;
        this.db.onversionchange = () => {
          this.db.close();
        };
        resolve();
      };
      request.onblocked = () => {
        console.warn('LaboPocketProDB upgrade blocked by another open tab.');
      };
      request.onerror = () => reject(request.error);
    });
  }

  async _ensureDefaultProfile() {
    const profiles = await this.getAll(STORES.PROFILE);
    if (profiles.length === 0) {
      await this._putLocal(STORES.PROFILE, { ...DEFAULT_PROFILE });
    }
  }

  generateId(prefix = 'id') {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
    }
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  // ==================== OPÉRATIONS GÉNÉRIQUES INDEXEDDB ====================

  getAll(storeName) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  getById(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  _putLocal(storeName, data) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).put(data);
      req.onsuccess = () => resolve(data);
      req.onerror = () => reject(req.error);
    });
  }

  _deleteLocal(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  _clearStore(storeName) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async _saveWithSync(storeName, doc) {
    const enriched = {
      ...doc,
      updatedAt: new Date().toISOString()
    };
    await this._putLocal(storeName, enriched);
    await this._enqueueSync(storeName, 'upsert', enriched.id, enriched);
    this.flushSyncQueue();
    return enriched;
  }

  async _enqueueSync(storeName, operation, docId, payload) {
    if (storeName === STORES.SYNC_QUEUE || storeName === STORES.META) return;
    const queueItem = {
      id: `${storeName}__${docId}`,
      storeName,
      operation,
      docId,
      payload,
      updatedAt: new Date().toISOString()
    };
    await this._putLocal(STORES.SYNC_QUEUE, queueItem);
    this._notifySyncChange();
  }

  // ==================== API MÉTIER : PROFIL DÉLÉGUÉ ====================

  async getProfile() {
    const all = await this.getAll(STORES.PROFILE);
    return all[0] || { ...DEFAULT_PROFILE };
  }

  async saveProfile(profileData) {
    const existing = await this.getProfile();
    const record = {
      ...existing,
      ...profileData,
      id: existing.id || 'default_delegate'
    };
    return this._saveWithSync(STORES.PROFILE, record);
  }

  // ==================== API MÉTIER : CATALOGUE MÉDICAMENTS ====================

  async getMedications() {
    const list = await this.getAll(STORES.MEDICATIONS);
    return list.sort((a, b) => a.nomCommercial.localeCompare(b.nomCommercial, 'fr'));
  }

  async findMedicationByBarcode(code) {
    if (!code) return null;
    const clean = String(code).trim();
    const all = await this.getMedications();
    // Correspondance exacte ou inclusion dans un DataMatrix GS1 (GTIN)
    return (
      all.find((m) => m.codeBarre && m.codeBarre.trim() === clean) ||
      all.find((m) => m.codeBarre && clean.includes(m.codeBarre.trim())) ||
      null
    );
  }

  async saveMedication(medData) {
    const record = {
      id: medData.id || this.generateId('med'),
      nomCommercial: (medData.nomCommercial || '').trim(),
      dci: (medData.dci || '').trim(),
      dosage: (medData.dosage || '').trim(),
      formeGalenique: medData.formeGalenique || 'Comprimé',
      conditionnement: (medData.conditionnement || 'Boîte').trim(),
      codeBarre: (medData.codeBarre || '').trim(),
      numeroLot: (medData.numeroLot || '').trim(),
      datePeremption: medData.datePeremption || '',
      quantiteStockActuel: Math.max(0, Number(medData.quantiteStockActuel) || 0),
      seuilAlerteStock: Math.max(1, Number(medData.seuilAlerteStock) || 10)
    };
    return this._saveWithSync(STORES.MEDICATIONS, record);
  }

  /**
   * Enregistre un approvisionnement laboratoire (ENTREE_LABO) ou un retour périmé (PERIME_RETOUR).
   */
  async recordStockMovement({ medicamentId, typeMouvement, quantite, numeroLot, datePeremption, commentaire }) {
    const med = await this.getById(STORES.MEDICATIONS, medicamentId);
    if (!med) {
      throw new Error('Médicament introuvable dans le catalogue.');
    }

    const qty = Math.floor(Number(quantite));
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error('La quantité doit être un entier strictement positif.');
    }

    let nextStock = Number(med.quantiteStockActuel) || 0;
    if (typeMouvement === 'ENTREE_LABO') {
      nextStock += qty;
    } else if (typeMouvement === 'PERIME_RETOUR') {
      if (qty > nextStock) {
        throw new Error(`Stock insuffisant pour déclarer ${qty} boîte(s) en retour (disponible : ${nextStock}).`);
      }
      nextStock -= qty;
    } else {
      throw new Error('Type de mouvement non reconnu.');
    }

    const updatedMed = await this.saveMedication({
      ...med,
      numeroLot: numeroLot ? numeroLot.trim() : med.numeroLot,
      datePeremption: datePeremption || med.datePeremption,
      quantiteStockActuel: nextStock
    });

    const movement = {
      id: this.generateId('mov'),
      typeMouvement,
      dateHeure: new Date().toISOString(),
      medicamentId: updatedMed.id,
      medicamentNomSnapshot: `${updatedMed.nomCommercial} (${updatedMed.dci} ${updatedMed.dosage})`,
      medicamentDciSnapshot: updatedMed.dci,
      medicamentDosageSnapshot: updatedMed.dosage,
      numeroLot: updatedMed.numeroLot,
      quantite: qty,
      praticienId: null,
      praticienNomSnapshot: null,
      praticienProfessionSnapshot: null,
      praticienSpecialiteSnapshot: null,
      praticienLieuExerciceSnapshot: null,
      commentaire: (commentaire || '').trim()
    };

    await this._saveWithSync(STORES.MOVEMENTS, movement);
    this._triggerAutoBackupIfEnabled();
    return { medication: updatedMed, movement };
  }

  // ==================== API MÉTIER : ANNUAIRE PRATICIENS ====================

  async getPractitioners() {
    const list = await this.getAll(STORES.PRACTITIONERS);
    return list.sort((a, b) => a.nomComplet.localeCompare(b.nomComplet, 'fr'));
  }

  async savePractitioner(pracData) {
    const allowedProfessions = ['Médecin', 'Pharmacien', 'Dentiste'];
    const profession = allowedProfessions.includes(pracData.profession) ? pracData.profession : 'Médecin';

    const record = {
      id: pracData.id || this.generateId('prac'),
      titre: pracData.titre || 'Dr.',
      nomComplet: (pracData.nomComplet || '').trim(),
      profession,
      specialite: (pracData.specialite || '').trim(),
      lieuExercice: (pracData.lieuExercice || '').trim(),
      telephone: (pracData.telephone || '').trim(),
      notes: (pracData.notes || '').trim()
    };
    return this._saveWithSync(STORES.PRACTITIONERS, record);
  }

  // ==================== API MÉTIER : DISTRIBUTION / REMISE ====================

  async getMovements() {
    const list = await this.getAll(STORES.MOVEMENTS);
    return list.sort((a, b) => new Date(b.dateHeure) - new Date(a.dateHeure));
  }

  /**
   * Validation atomique d'une remise multi-produits à un praticien.
   * Vérifie que chaque quantité demandée est <= quantiteStockActuel avant de débiter.
   */
  async recordDistribution({ praticienId, items, commentaire }) {
    const practitioner = await this.getById(STORES.PRACTITIONERS, praticienId);
    if (!practitioner) {
      throw new Error('Veuillez sélectionner un praticien valide.');
    }
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('Le panier de remise est vide.');
    }

    // 1. Vérification bloquante sur l'ensemble du panier
    const validatedItems = [];
    for (const item of items) {
      const med = await this.getById(STORES.MEDICATIONS, item.medicamentId);
      if (!med) {
        throw new Error('Un médicament du panier est introuvable.');
      }
      const qty = Math.floor(Number(item.quantite));
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error(`Quantité invalide pour ${med.nomCommercial}.`);
      }
      if (qty > Number(med.quantiteStockActuel)) {
        throw new Error(
          `Stock insuffisant pour ${med.nomCommercial} : demandé ${qty}, disponible ${med.quantiteStockActuel}.`
        );
      }
      validatedItems.push({ med, qty });
    }

    // 2. Exécution des débits de stock et création des mouvements horodatés
    const nowIso = new Date().toISOString();
    const createdMovements = [];
    const practitionerFullName = `${practitioner.titre} ${practitioner.nomComplet}`.trim();

    for (const { med, qty } of validatedItems) {
      await this.saveMedication({
        ...med,
        quantiteStockActuel: Number(med.quantiteStockActuel) - qty
      });

      const movement = {
        id: this.generateId('mov'),
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: nowIso,
        medicamentId: med.id,
        medicamentNomSnapshot: `${med.nomCommercial} (${med.dci} ${med.dosage})`,
        medicamentDciSnapshot: med.dci,
        medicamentDosageSnapshot: med.dosage,
        numeroLot: med.numeroLot,
        quantite: qty,
        praticienId: practitioner.id,
        praticienNomSnapshot: practitionerFullName,
        praticienProfessionSnapshot: practitioner.profession,
        praticienSpecialiteSnapshot: practitioner.specialite,
        praticienLieuExerciceSnapshot: practitioner.lieuExercice,
        commentaire: (commentaire || '').trim()
      };

      await this._saveWithSync(STORES.MOVEMENTS, movement);
      createdMovements.push(movement);
    }

    this._triggerAutoBackupIfEnabled();
    return createdMovements;
  }

  // ==================== BASES DE DONNÉES PAR LABORATOIRE ====================

  async getLaboratories() {
    const list = await this.getAll(STORES.LABS);
    return list.sort((a, b) => (a.nom || '').localeCompare(b.nom || '', 'fr'));
  }

  async getActiveLaboratoryId() {
    const meta = await this.getById(STORES.META, 'active_lab_id');
    if (meta && meta.value) return meta.value;
    const labs = await this.getLaboratories();
    return labs[0]?.id || '';
  }

  async setActiveLaboratoryId(laboId) {
    await this._putLocal(STORES.META, { key: 'active_lab_id', value: laboId || '' });
    if (laboId) {
      const lab = await this.getById(STORES.LABS, laboId);
      if (lab) {
        const profile = await this.getProfile();
        await this.saveProfile({ ...profile, laboratoireNom: lab.nom });
      }
    }
  }

  async saveLaboratory({ id, nom, code, notes }) {
    const cleanName = (nom || '').trim();
    if (!cleanName) throw new Error('Le nom du laboratoire est requis.');
    const record = {
      id: id || this.generateId('lab'),
      nom: cleanName,
      code: (code || '').trim(),
      notes: (notes || '').trim(),
      updatedAt: new Date().toISOString()
    };
    await this._putLocal(STORES.LABS, record);
    const activeId = await this.getActiveLaboratoryId();
    if (!activeId) {
      await this.setActiveLaboratoryId(record.id);
    }
    return record;
  }

  async deleteLaboratory(laboId) {
    const refs = await this.getLabCatalog(laboId);
    for (const item of refs) {
      await this._deleteLocal(STORES.LAB_CATALOG, item.id);
    }
    await this._deleteLocal(STORES.LABS, laboId);
    const activeId = await this.getActiveLaboratoryId();
    if (activeId === laboId) {
      const remaining = await this.getLaboratories();
      await this._putLocal(STORES.META, { key: 'active_lab_id', value: remaining[0]?.id || '' });
    }
  }

  async getLabCatalog(laboId = null) {
    const all = await this.getAll(STORES.LAB_CATALOG);
    const filtered = laboId ? all.filter((item) => item.laboId === laboId) : all;
    return filtered.sort((a, b) => (a.nomCommercial || '').localeCompare(b.nomCommercial || '', 'fr'));
  }

  async saveLabCatalogItem(item) {
    if (!item.laboId) throw new Error('Laboratoire non sélectionné.');
    const cleanName = (item.nomCommercial || '').trim();
    if (!cleanName) throw new Error('Le nom commercial du médicament est requis.');
    const record = {
      id: item.id || this.generateId('refmed'),
      laboId: item.laboId,
      nomCommercial: cleanName,
      dci: (item.dci || '').trim(),
      dosage: (item.dosage || '').trim(),
      formeGalenique: (item.formeGalenique || 'Comprimé').trim(),
      conditionnement: (item.conditionnement || 'Boîte').trim(),
      codeBarre: (item.codeBarre || '').trim(),
      seuilAlerteStock: Math.max(1, Number(item.seuilAlerteStock) || 10)
    };
    await this._putLocal(STORES.LAB_CATALOG, record);
    return record;
  }

  async deleteLabCatalogItem(id) {
    await this._deleteLocal(STORES.LAB_CATALOG, id);
  }

  async importLabCatalogItems(laboId, rows, { replace = false } = {}) {
    if (!laboId) throw new Error('Veuillez sélectionner ou créer un laboratoire cible.');
    if (replace) {
      const existing = await this.getLabCatalog(laboId);
      for (const ex of existing) {
        await this._deleteLocal(STORES.LAB_CATALOG, ex.id);
      }
    }

    const current = await this.getLabCatalog(laboId);
    let imported = 0;
    let updated = 0;

    for (const raw of rows) {
      const nom = (raw.nomCommercial || '').trim();
      if (!nom) continue;
      const dosage = (raw.dosage || '').trim();
      const barcode = (raw.codeBarre || '').trim();

      const match = current.find(
        (c) =>
          (barcode && c.codeBarre && c.codeBarre === barcode) ||
          (c.nomCommercial.toLowerCase() === nom.toLowerCase() && (c.dosage || '').toLowerCase() === dosage.toLowerCase())
      );

      if (match) {
        await this.saveLabCatalogItem({ ...match, ...raw, id: match.id, laboId });
        updated += 1;
      } else {
        const created = await this.saveLabCatalogItem({ ...raw, laboId });
        current.push(created);
        imported += 1;
      }
    }
    return { imported, updated };
  }

  async importPractitioners(rows, { replace = false } = {}) {
    if (replace) {
      await this._clearStore(STORES.PRACTITIONERS);
    }

    const current = await this.getPractitioners();
    let imported = 0;
    let updated = 0;

    const normalizeProfession = (val) => {
      const v = String(val || '').toLowerCase();
      if (v.includes('pharm')) return 'Pharmacien';
      if (v.includes('dent') || v.includes('chirurgien-dent')) return 'Dentiste';
      return 'Médecin';
    };

    const normalizeTitre = (val, prof) => {
      const v = String(val || '').trim();
      if (['Dr.', 'Pr.', 'Pharm.'].includes(v)) return v;
      if (/^pr\b/i.test(v)) return 'Pr.';
      if (/^pharm/i.test(v) || prof === 'Pharmacien') return 'Pharm.';
      return 'Dr.';
    };

    for (const raw of rows) {
      const nomComplet = (raw.nomComplet || '').trim();
      if (!nomComplet) continue;
      const profession = normalizeProfession(raw.profession);
      const titre = normalizeTitre(raw.titre, profession);
      const lieuExercice = (raw.lieuExercice || 'Non précisé').trim();

      const match = current.find(
        (p) =>
          p.nomComplet.toLowerCase() === nomComplet.toLowerCase() &&
          p.lieuExercice.toLowerCase() === lieuExercice.toLowerCase()
      );

      const payload = {
        id: match ? match.id : undefined,
        titre,
        nomComplet,
        profession,
        specialite: (raw.specialite || (profession === 'Pharmacien' ? 'Officine' : profession === 'Dentiste' ? 'Chirurgien-dentiste' : 'Généraliste')).trim(),
        lieuExercice,
        telephone: (raw.telephone || '').trim(),
        notes: (raw.notes || '').trim()
      };

      const saved = await this.savePractitioner(payload);
      if (match) {
        updated += 1;
      } else {
        current.push(saved);
        imported += 1;
      }
    }
    return { imported, updated };
  }

  async deletePractitioner(id) {
    await this._deleteLocal(STORES.PRACTITIONERS, id);
  }

  // ==================== SAUVEGARDE LOCALE (DOSSIER) & RESTAURATION ====================

  isDirectoryPickerSupported() {
    return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
  }

  async isAutoBackupEnabled() {
    const meta = await this.getById(STORES.META, 'auto_backup_enabled');
    return meta ? Boolean(meta.value) : false;
  }

  async setAutoBackupEnabled(enabled) {
    await this._putLocal(STORES.META, { key: 'auto_backup_enabled', value: Boolean(enabled) });
  }

  _triggerAutoBackupIfEnabled() {
    this.isAutoBackupEnabled().then((enabled) => {
      if (enabled) {
        this.runLocalBackup({ auto: true }).catch(() => {});
      }
    });
  }

  async chooseBackupDirectory() {
    if (!this.isDirectoryPickerSupported()) {
      throw new Error('La sélection directe de dossier est supportée sur Chrome / Edge (Bureau & Android récent). Utilisez les sauvegardes locales intégrées ou l’export JSON ci-dessous.');
    }
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await this._putLocal(STORES.META, {
      key: 'backup_dir_handle',
      value: handle,
      dirName: handle.name,
      selectedAt: new Date().toISOString()
    });
    const res = await this.runLocalBackup({ auto: false });
    return { dirName: handle.name, ...res };
  }

  async clearBackupDirectory() {
    await this._deleteLocal(STORES.META, 'backup_dir_handle');
  }

  async getBackupDirectoryStatus() {
    const entry = await this.getById(STORES.META, 'backup_dir_handle');
    if (!entry || !entry.value) {
      return { configured: false, dirName: null, permission: 'none', supported: this.isDirectoryPickerSupported() };
    }
    const handle = entry.value;
    let permission = 'unknown';
    try {
      if (typeof handle.queryPermission === 'function') {
        permission = await handle.queryPermission({ mode: 'readwrite' });
      }
    } catch (e) {
      permission = 'prompt';
    }
    return {
      configured: true,
      dirName: entry.dirName || handle.name,
      permission,
      supported: this.isDirectoryPickerSupported(),
      handle
    };
  }

  async requestBackupDirectoryPermission() {
    const st = await this.getBackupDirectoryStatus();
    if (!st.configured || !st.handle) return false;
    if (st.permission === 'granted') return true;
    const res = await st.handle.requestPermission({ mode: 'readwrite' });
    return res === 'granted';
  }

  async exportFullBackupJson() {
    const [
      profil_delegue,
      laboratoires,
      referentiel_medicaments,
      catalogue_medicaments,
      annuaire_praticiens,
      mouvements_stock,
      activeLabId
    ] = await Promise.all([
      this.getAll(STORES.PROFILE),
      this.getAll(STORES.LABS),
      this.getAll(STORES.LAB_CATALOG),
      this.getAll(STORES.MEDICATIONS),
      this.getAll(STORES.PRACTITIONERS),
      this.getAll(STORES.MOVEMENTS),
      this.getActiveLaboratoryId()
    ]);

    return JSON.stringify(
      {
        app: 'LaboPocket Pro',
        formatVersion: 2,
        exportedAt: new Date().toISOString(),
        activeLabId,
        profil_delegue,
        laboratoires,
        referentiel_medicaments,
        catalogue_medicaments,
        annuaire_praticiens,
        mouvements_stock
      },
      null,
      2
    );
  }

  async runLocalBackup({ auto = false, maxBackups = 5 } = {}) {
    const jsonContent = await this.exportFullBackupJson();
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const filename = `labopocket_backup_${stamp}.json`;

    // 1. Toujours conserver un instantané rotatif (5 max) dans IndexedDB
    const snapshot = {
      id: `bkp_${stamp}_${Math.random().toString(36).slice(2, 6)}`,
      filename,
      createdAt: now.toISOString(),
      sizeBytes: jsonContent.length,
      auto,
      content: jsonContent
    };
    await this._putLocal(STORES.LOCAL_BACKUPS, snapshot);

    const allSnaps = (await this.getAll(STORES.LOCAL_BACKUPS)).sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );
    for (let i = maxBackups; i < allSnaps.length; i++) {
      await this._deleteLocal(STORES.LOCAL_BACKUPS, allSnaps[i].id);
    }

    // 2. Si un dossier physique local a été choisi, écrire le fichier et appliquer la rotation sur 5 fichiers
    let writtenToFolder = false;
    let folderError = null;
    const dirStatus = await this.getBackupDirectoryStatus();

    if (dirStatus.configured && dirStatus.handle) {
      try {
        let perm = dirStatus.permission;
        if (!auto && perm !== 'granted') {
          perm = await dirStatus.handle.requestPermission({ mode: 'readwrite' });
        }
        if (perm === 'granted') {
          const fileHandle = await dirStatus.handle.getFileHandle(filename, { create: true });
          const writable = await fileHandle.createWritable();
          await writable.write(jsonContent);
          await writable.close();
          writtenToFolder = true;

          // Rotation stricte sur maxBackups fichiers dans le dossier local
          const folderFiles = [];
          for await (const [name, handle] of dirStatus.handle.entries()) {
            if (handle.kind === 'file' && name.startsWith('labopocket_backup_') && name.endsWith('.json')) {
              folderFiles.push(name);
            }
          }
          folderFiles.sort().reverse();
          for (let i = maxBackups; i < folderFiles.length; i++) {
            await dirStatus.handle.removeEntry(folderFiles[i]);
          }
        }
      } catch (err) {
        folderError = err.message;
      }
    }

    return { filename, writtenToFolder, folderError, dirName: dirStatus.dirName };
  }

  async listLocalBackups() {
    const internal = (await this.getAll(STORES.LOCAL_BACKUPS)).sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );

    const folderFiles = [];
    const dirStatus = await this.getBackupDirectoryStatus();
    if (dirStatus.configured && dirStatus.handle && dirStatus.permission === 'granted') {
      try {
        for await (const [name, handle] of dirStatus.handle.entries()) {
          if (handle.kind === 'file' && name.endsWith('.json')) {
            const f = await handle.getFile();
            folderFiles.push({
              name,
              sizeBytes: f.size,
              lastModified: new Date(f.lastModified).toISOString()
            });
          }
        }
        folderFiles.sort((a, b) => b.name.localeCompare(a.name));
      } catch (e) {
        // Ignore si dossier inaccessible
      }
    }

    return { internal, folderFiles, dirStatus };
  }

  async restoreFromFolderFile(filename) {
    const dirStatus = await this.getBackupDirectoryStatus();
    if (!dirStatus.configured || !dirStatus.handle) {
      throw new Error('Aucun dossier de sauvegarde configuré.');
    }
    const granted = await this.requestBackupDirectoryPermission();
    if (!granted) {
      throw new Error('Permission d’accès au dossier refusée.');
    }
    const fileHandle = await dirStatus.handle.getFileHandle(filename);
    const file = await fileHandle.getFile();
    const text = await file.text();
    return this.importFullBackupJson(text, { merge: false });
  }

  async restoreFromInternalBackup(backupId) {
    const snap = await this.getById(STORES.LOCAL_BACKUPS, backupId);
    if (!snap || !snap.content) throw new Error('Sauvegarde introuvable.');
    return this.importFullBackupJson(snap.content, { merge: false });
  }

  async importFullBackupJson(jsonString, { merge = false } = {}) {
    let data;
    try {
      data = JSON.parse(jsonString);
    } catch (e) {
      throw new Error('Le fichier sélectionné n’est pas un fichier JSON valide.');
    }

    if (!data || typeof data !== 'object' || (!Array.isArray(data.catalogue_medicaments) && !Array.isArray(data.annuaire_praticiens))) {
      throw new Error('Format de sauvegarde LaboPocket Pro non reconnu.');
    }

    if (!merge) {
      await Promise.all([
        this._clearStore(STORES.MEDICATIONS),
        this._clearStore(STORES.PRACTITIONERS),
        this._clearStore(STORES.MOVEMENTS),
        this._clearStore(STORES.LABS),
        this._clearStore(STORES.LAB_CATALOG),
        this._clearStore(STORES.SYNC_QUEUE)
      ]);
    }

    if (Array.isArray(data.profil_delegue) && data.profil_delegue.length > 0 && !merge) {
      await this._putLocal(STORES.PROFILE, data.profil_delegue[0]);
    }
    if (Array.isArray(data.laboratoires)) {
      for (const lab of data.laboratoires) await this._putLocal(STORES.LABS, lab);
    }
    if (Array.isArray(data.referentiel_medicaments)) {
      for (const ref of data.referentiel_medicaments) await this._putLocal(STORES.LAB_CATALOG, ref);
    }
    if (Array.isArray(data.catalogue_medicaments)) {
      for (const med of data.catalogue_medicaments) await this._putLocal(STORES.MEDICATIONS, med);
    }
    if (Array.isArray(data.annuaire_praticiens)) {
      for (const p of data.annuaire_praticiens) await this._putLocal(STORES.PRACTITIONERS, p);
    }
    if (Array.isArray(data.mouvements_stock)) {
      for (const mov of data.mouvements_stock) await this._putLocal(STORES.MOVEMENTS, mov);
    }
    if (data.activeLabId) {
      await this._putLocal(STORES.META, { key: 'active_lab_id', value: data.activeLabId });
    }

    await this._notifySyncChange();
    return {
      medications: (data.catalogue_medicaments || []).length,
      practitioners: (data.annuaire_praticiens || []).length,
      movements: (data.mouvements_stock || []).length,
      labs: (data.laboratoires || []).length
    };
  }

  // ==================== STATUT STOCK & ALERTES ====================

  getMedicationStatus(med) {
    const qty = Number(med.quantiteStockActuel) || 0;
    const threshold = Number(med.seuilAlerteStock) || 10;
    const daysToExpiry = this.getDaysUntilExpiry(med.datePeremption);

    const isOut = qty <= 0;
    const isExpired = daysToExpiry !== null && daysToExpiry < 0;
    const isLow = !isOut && qty < threshold;
    const isExpiringSoon = daysToExpiry !== null && daysToExpiry >= 0 && daysToExpiry < 90;

    let severity = 'ok';
    let label = 'Stock OK';

    if (isExpired) {
      severity = 'danger';
      label = 'Périmé';
    } else if (isOut) {
      severity = 'danger';
      label = 'Rupture';
    } else if (isLow && isExpiringSoon) {
      severity = 'warn';
      label = 'Stock bas & Péremption proche';
    } else if (isExpiringSoon) {
      severity = 'warn';
      label = `Périme dans ${daysToExpiry}j`;
    } else if (isLow) {
      severity = 'warn';
      label = 'Stock faible';
    }

    return { severity, label, isOut, isExpired, isLow, isExpiringSoon, daysToExpiry };
  }

  getDaysUntilExpiry(dateStr) {
    if (!dateStr) return null;
    const target = new Date(`${dateStr}T00:00:00`);
    if (Number.isNaN(target.getTime())) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
  }

  // ==================== FIREBASE AUTH & FIRESTORE SYNC ====================

  onSyncStatusChange(callback) {
    this.syncListeners.push(callback);
  }

  async _notifySyncChange() {
    const status = await this.getSyncStatus();
    this.syncListeners.forEach((cb) => cb(status));
  }

  async getSyncStatus() {
    const pending = await this.getAll(STORES.SYNC_QUEUE);
    return {
      online: navigator.onLine,
      cloudConfigured: Boolean(this.fbFirestore),
      authenticated: Boolean(this.currentUser),
      userEmail: this.currentUser ? this.currentUser.email : null,
      delegueId: this.currentUser ? this.currentUser.uid : null,
      laboratoireId: this.laboratoireId,
      pendingCount: pending.length,
      isSyncing: this.isSyncing
    };
  }

  async _initFirebaseFromMeta() {
    const cfgEntry = await this.getById(STORES.META, 'firebase_config');
    if (cfgEntry && cfgEntry.value) {
      await this.configureFirebase(cfgEntry.value, cfgEntry.laboratoireId || this.laboratoireId, false);
    }
  }

  async configureFirebase(configObj, laboratoireId, persist = true) {
    if (typeof firebase === 'undefined') {
      throw new Error('SDK Firebase indisponible hors-ligne. Réessayez avec une connexion Internet.');
    }
    if (!configObj || !configObj.apiKey || !configObj.projectId) {
      throw new Error('Configuration Firebase invalide (apiKey et projectId requis).');
    }

    this.laboratoireId = (laboratoireId || 'labo-default').trim() || 'labo-default';
    localStorage.setItem('lp_lab_id', this.laboratoireId);

    if (persist) {
      await this._putLocal(STORES.META, {
        key: 'firebase_config',
        value: configObj,
        laboratoireId: this.laboratoireId
      });
    }

    if (!firebase.apps.length) {
      this.fbApp = firebase.initializeApp(configObj);
    } else {
      this.fbApp = firebase.app();
    }

    this.fbAuth = firebase.auth();
    this.fbFirestore = firebase.firestore();

    // Persistance hors-ligne Firestore native en complément d'IndexedDB
    try {
      await this.fbFirestore.enablePersistence({ synchronizeTabs: true });
    } catch (e) {
      // Ignore si déjà activée ou non supportée dans un onglet multiple
    }

    this.fbAuth.onAuthStateChanged((user) => {
      this.currentUser = user;
      this._notifySyncChange();
      if (user && navigator.onLine) {
        this.flushSyncQueue();
      }
    });

    await this._notifySyncChange();
  }

  async signInFirebase(email, password) {
    if (!this.fbAuth) throw new Error('Veuillez d’abord enregistrer la configuration Firebase.');
    const cred = await this.fbAuth.signInWithEmailAndPassword(email.trim(), password);
    this.currentUser = cred.user;
    await this._notifySyncChange();
    await this.flushSyncQueue();
    return cred.user;
  }

  async registerFirebase(email, password) {
    if (!this.fbAuth) throw new Error('Veuillez d’abord enregistrer la configuration Firebase.');
    const cred = await this.fbAuth.createUserWithEmailAndPassword(email.trim(), password);
    this.currentUser = cred.user;
    // Enfile toute la base locale pour une première synchronisation vers le cloud
    await this.enqueueAllLocalRecords();
    await this.flushSyncQueue();
    return cred.user;
  }

  async signOutFirebase() {
    if (this.fbAuth) {
      await this.fbAuth.signOut();
    }
    this.currentUser = null;
    await this._notifySyncChange();
  }

  async enqueueAllLocalRecords() {
    const storeList = [STORES.PROFILE, STORES.MEDICATIONS, STORES.PRACTITIONERS, STORES.MOVEMENTS];
    for (const storeName of storeList) {
      const items = await this.getAll(storeName);
      for (const item of items) {
        await this._enqueueSync(storeName, 'upsert', item.id, item);
      }
    }
  }

  /**
   * Synchronise les opérations en attente vers Cloud Firestore dès que la connexion est rétablie.
   * Structure isolée par laboratoireId et delegueId.
   */
  async flushSyncQueue() {
    if (this.isSyncing || !navigator.onLine || !this.fbFirestore || !this.currentUser) {
      return { synced: 0 };
    }

    const queue = await this.getAll(STORES.SYNC_QUEUE);
    if (queue.length === 0) {
      return { synced: 0 };
    }

    this.isSyncing = true;
    await this._notifySyncChange();

    let synced = 0;
    const delegueId = this.currentUser.uid;

    try {
      for (const item of queue) {
        const docRef = this.fbFirestore
          .collection('laboratoires')
          .doc(this.laboratoireId)
          .collection('delegues')
          .doc(delegueId)
          .collection(item.storeName)
          .doc(item.docId);

        if (item.operation === 'delete') {
          await docRef.delete();
        } else {
          await docRef.set(
            {
              ...item.payload,
              delegueId,
              laboratoireId: this.laboratoireId,
              syncedAt: new Date().toISOString()
            },
            { merge: true }
          );
        }
        await this._deleteLocal(STORES.SYNC_QUEUE, item.id);
        synced += 1;
      }
    } finally {
      this.isSyncing = false;
      await this._notifySyncChange();
    }

    return { synced };
  }

  // ==================== JEU DE DONNÉES DE DÉMONSTRATION ====================

  async clearAllData() {
    await Promise.all([
      this._clearStore(STORES.MEDICATIONS),
      this._clearStore(STORES.PRACTITIONERS),
      this._clearStore(STORES.MOVEMENTS),
      this._clearStore(STORES.LABS),
      this._clearStore(STORES.LAB_CATALOG),
      this._clearStore(STORES.SYNC_QUEUE)
    ]);
    await this._putLocal(STORES.META, { key: 'active_lab_id', value: '' });
    const lic = window.LaboLicense ? await window.LaboLicense.getSavedLicense() : null;
    await this._putLocal(STORES.PROFILE, {
      ...DEFAULT_PROFILE,
      ...(lic ? { laboratoireNom: lic.laboratoireNom, nomComplet: lic.delegueNom } : {})
    });
    await this._notifySyncChange();
  }

  /**
   * Charge un jeu de données réaliste (profil, 7 médicaments, 8 praticiens,
   * approvisionnements + remises réparties sur aujourd'hui, cette semaine, ce mois et cette année).
   */
  async seedDemoData() {
    await this.clearAllData();

    const today = new Date();
    const fmtDate = (d) => {
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${yyyy}-${mm}-${dd}`;
    };
    const addDays = (days) => {
      const d = new Date(today);
      d.setDate(d.getDate() + days);
      return d;
    };
    const isoAtOffset = (daysOffset, hour = 10, minute = 15) => {
      const d = addDays(daysOffset);
      d.setHours(hour, minute, 0, 0);
      return d.toISOString();
    };

    const lic = window.LaboLicense ? await window.LaboLicense.getSavedLicense() : null;
    const profile = {
      id: 'default_delegate',
      nomComplet: lic ? lic.delegueNom : 'Dr. Sami Ben Mansour',
      matricule: 'MP-2026-042',
      laboratoireNom: lic ? lic.laboratoireNom : 'Laboratoires MEDIPHARMA',
      zoneGeographique: 'Grand Tunis — Ariane & Centre',
      telephone: '+216 98 412 500',
      email: 's.benmansour@medipharma-lab.com',
      signatureBase64: ''
    };
    await this._putLocal(STORES.PROFILE, profile);

    const demoLabs = [
      { id: 'lab_medipharma', nom: 'Laboratoires MEDIPHARMA', code: 'MDP', notes: 'Gamme Cardio, Antibiothérapie, Gastro & Dentaire' },
      { id: 'lab_sanofi', nom: 'SANOFI — Division Ville', code: 'SNF', notes: 'Gamme Antalgie, Diabétologie & Cardiovasculaire' }
    ];
    for (const l of demoLabs) {
      await this._putLocal(STORES.LABS, l);
    }
    await this._putLocal(STORES.META, { key: 'active_lab_id', value: 'lab_medipharma' });

    const demoRefMeds = [
      { id: 'ref_1', laboId: 'lab_medipharma', nomCommercial: 'CARDIOVAL 80 mg', dci: 'Valsartan', dosage: '80 mg', formeGalenique: 'Comprimé', conditionnement: 'Boîte de 28', codeBarre: '3400930001122', seuilAlerteStock: 10 },
      { id: 'ref_2', laboId: 'lab_medipharma', nomCommercial: 'AMOXIPRO 1 g', dci: 'Amoxicilline', dosage: '1 g', formeGalenique: 'Comprimé', conditionnement: 'Boîte de 12', codeBarre: '3400930002244', seuilAlerteStock: 10 },
      { id: 'ref_3', laboId: 'lab_medipharma', nomCommercial: 'GASTROZEN 20 mg', dci: 'Oméprazole', dosage: '20 mg', formeGalenique: 'Gélule', conditionnement: 'Boîte de 14', codeBarre: '3400930005500', seuilAlerteStock: 12 },
      { id: 'ref_4', laboId: 'lab_medipharma', nomCommercial: 'DENTASEPT 0,12 %', dci: 'Chlorhexidine', dosage: '0,12 %', formeGalenique: 'Sirop', conditionnement: 'Flacon 200 ml', codeBarre: '3400930006622', seuilAlerteStock: 8 },
      { id: 'ref_5', laboId: 'lab_sanofi', nomCommercial: 'DIABNORM 850 mg', dci: 'Metformine', dosage: '850 mg', formeGalenique: 'Comprimé', conditionnement: 'Boîte de 30', codeBarre: '3400930003366', seuilAlerteStock: 10 },
      { id: 'ref_6', laboId: 'lab_sanofi', nomCommercial: 'ALGIKALM 50 mg', dci: 'Kétoprofène', dosage: '50 mg', formeGalenique: 'Gélule', conditionnement: 'Boîte de 20', codeBarre: '3400930004488', seuilAlerteStock: 10 }
    ];
    for (const r of demoRefMeds) {
      await this._putLocal(STORES.LAB_CATALOG, r);
    }

    const meds = [
      {
        id: 'med_cardioval',
        nomCommercial: 'CARDIOVAL 80 mg',
        dci: 'Valsartan',
        dosage: '80 mg',
        formeGalenique: 'Comprimé',
        conditionnement: 'Boîte de 28',
        codeBarre: '3400930001122',
        numeroLot: 'CV26A14',
        datePeremption: fmtDate(addDays(420)),
        quantiteStockActuel: 42,
        seuilAlerteStock: 10
      },
      {
        id: 'med_amoxipro',
        nomCommercial: 'AMOXIPRO 1 g',
        dci: 'Amoxicilline',
        dosage: '1 g',
        formeGalenique: 'Comprimé',
        conditionnement: 'Boîte de 12',
        codeBarre: '3400930002244',
        numeroLot: 'AX26B08',
        datePeremption: fmtDate(addDays(310)),
        quantiteStockActuel: 26,
        seuilAlerteStock: 10
      },
      {
        id: 'med_diabnorm',
        nomCommercial: 'DIABNORM 850 mg',
        dci: 'Metformine',
        dosage: '850 mg',
        formeGalenique: 'Comprimé',
        conditionnement: 'Boîte de 30',
        codeBarre: '3400930003366',
        numeroLot: 'DB25C19',
        datePeremption: fmtDate(addDays(58)), // Péremption proche (< 90 jours)
        quantiteStockActuel: 18,
        seuilAlerteStock: 10
      },
      {
        id: 'med_algikalm',
        nomCommercial: 'ALGIKALM 50 mg',
        dci: 'Kétoprofène',
        dosage: '50 mg',
        formeGalenique: 'Gélule',
        conditionnement: 'Boîte de 20',
        codeBarre: '3400930004488',
        numeroLot: 'AK26D02',
        datePeremption: fmtDate(addDays(240)),
        quantiteStockActuel: 6, // Stock faible (< 10)
        seuilAlerteStock: 10
      },
      {
        id: 'med_gastrozen',
        nomCommercial: 'GASTROZEN 20 mg',
        dci: 'Oméprazole',
        dosage: '20 mg',
        formeGalenique: 'Gélule',
        conditionnement: 'Boîte de 14',
        codeBarre: '3400930005500',
        numeroLot: 'GZ26E11',
        datePeremption: fmtDate(addDays(500)),
        quantiteStockActuel: 35,
        seuilAlerteStock: 12
      },
      {
        id: 'med_dentasept',
        nomCommercial: 'DENTASEPT 0,12 %',
        dci: 'Chlorhexidine',
        dosage: '0,12 %',
        formeGalenique: 'Sirop',
        conditionnement: 'Flacon 200 ml',
        codeBarre: '3400930006622',
        numeroLot: 'DS26F05',
        datePeremption: fmtDate(addDays(290)),
        quantiteStockActuel: 15,
        seuilAlerteStock: 8
      },
      {
        id: 'med_bronchovital',
        nomCommercial: 'BRONCHOVITAL 200 mg',
        dci: 'Acétylcystéine',
        dosage: '200 mg',
        formeGalenique: 'Sachet',
        conditionnement: 'Boîte de 20',
        codeBarre: '3400930007744',
        numeroLot: 'BV24Z09',
        datePeremption: fmtDate(addDays(-12)), // Périmé (rouge)
        quantiteStockActuel: 4,
        seuilAlerteStock: 10
      }
    ];

    for (const m of meds) {
      await this._putLocal(STORES.MEDICATIONS, m);
    }

    const practitioners = [
      {
        id: 'prac_benali',
        titre: 'Dr.',
        nomComplet: 'Karim Benali',
        profession: 'Médecin',
        specialite: 'Cardiologue',
        lieuExercice: 'Cabinet Cœur & Santé, Av. Habib Bourguiba — Tunis',
        telephone: '+216 71 320 110',
        notes: 'Reçoit sans RDV entre 12h et 13h.'
      },
      {
        id: 'prac_trabelsi',
        titre: 'Pr.',
        nomComplet: 'Leila Trabelsi',
        profession: 'Médecin',
        specialite: 'Endocrinologue',
        lieuExercice: 'CHU La Rabta, Service Endocrinologie — Tunis',
        telephone: '+216 71 578 200',
        notes: 'Staff médical le mercredi matin.'
      },
      {
        id: 'prac_khelifi',
        titre: 'Pharm.',
        nomComplet: 'Amine Khelifi',
        profession: 'Pharmacien',
        specialite: 'Officine',
        lieuExercice: 'Pharmacie El Manar II — Tunis',
        telephone: '+216 71 884 410',
        notes: 'Forte rotation en antibiothérapie et gastro.'
      },
      {
        id: 'prac_gharbi',
        titre: 'Dr.',
        nomComplet: 'Yasmine Gharbi',
        profession: 'Dentiste',
        specialite: 'Chirurgien-dentiste',
        lieuExercice: 'Centre Dentaire Les Berges du Lac — Tunis',
        telephone: '+216 71 961 305',
        notes: 'Intéressée par les bains de bouche et antalgiques.'
      },
      {
        id: 'prac_mansouri',
        titre: 'Dr.',
        nomComplet: 'Nabil Mansouri',
        profession: 'Médecin',
        specialite: 'Médecin Généraliste',
        lieuExercice: 'Polyclinique Ennasr II — Ariana',
        telephone: '+216 70 823 900',
        notes: ''
      },
      {
        id: 'prac_zouari',
        titre: 'Pharm.',
        nomComplet: 'Ines Zouari',
        profession: 'Pharmacien',
        specialite: 'Pharmacie de nuit',
        lieuExercice: 'Pharmacie Centrale La Marsa — Marsa',
        telephone: '+216 71 740 880',
        notes: ''
      },
      {
        id: 'prac_hamdi',
        titre: 'Dr.',
        nomComplet: 'Mehdi Hamdi',
        profession: 'Dentiste',
        specialite: 'Implantologie',
        lieuExercice: 'Clinique Dentaire El Ghazela — Ariana',
        telephone: '+216 70 680 120',
        notes: ''
      }
    ];

    for (const p of practitioners) {
      await this._putLocal(STORES.PRACTITIONERS, p);
    }

    // Mouvements réalistes : Entrées labo + Remises aujourd'hui, cette semaine, ce mois et plus tôt dans l'année
    const rawMovements = [
      // Entrées Labo
      {
        id: 'mov_demo_ent1',
        typeMouvement: 'ENTREE_LABO',
        dateHeure: isoAtOffset(-15, 8, 30),
        med: meds[0],
        quantite: 60,
        prac: null,
        commentaire: 'Dotation mensuelle Labo BL-2026-089'
      },
      {
        id: 'mov_demo_ent2',
        typeMouvement: 'ENTREE_LABO',
        dateHeure: isoAtOffset(-10, 9, 0),
        med: meds[4],
        quantite: 50,
        prac: null,
        commentaire: 'Réassortiment secteur Grand Tunis'
      },
      // Remises AUJOURD'HUI (pour tester Rapport Journalier & KPI du jour)
      {
        id: 'mov_demo_t1',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(0, 9, 15),
        med: meds[0],
        quantite: 6,
        prac: practitioners[0],
        commentaire: 'Visite matinale — suivi hypertension'
      },
      {
        id: 'mov_demo_t2',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(0, 9, 20),
        med: meds[4],
        quantite: 4,
        prac: practitioners[0],
        commentaire: 'Protection gastrique associée'
      },
      {
        id: 'mov_demo_t3',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(0, 10, 5),
        med: meds[5],
        quantite: 5,
        prac: practitioners[3],
        commentaire: 'Échantillons post-extraction'
      },
      {
        id: 'mov_demo_t4',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(0, 10, 10),
        med: meds[3],
        quantite: 3,
        prac: practitioners[3],
        commentaire: 'Antalgie post-opératoire'
      },
      // Remises CETTE SEMAINE (J-1, J-2)
      {
        id: 'mov_demo_w1',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(-1, 11, 30),
        med: meds[1],
        quantite: 8,
        prac: practitioners[2],
        commentaire: 'Présentation nouveau conditionnement'
      },
      {
        id: 'mov_demo_w2',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(-2, 14, 45),
        med: meds[2],
        quantite: 10,
        prac: practitioners[1],
        commentaire: 'Service endocrinologie — patients nouvellement diagnostiqués'
      },
      // Remises CE MOIS (J-9, J-12)
      {
        id: 'mov_demo_m1',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(-5, 10, 20),
        med: meds[1],
        quantite: 6,
        prac: practitioners[4],
        commentaire: 'Visite polyclinique'
      },
      {
        id: 'mov_demo_m2',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(-6, 16, 10),
        med: meds[4],
        quantite: 8,
        prac: practitioners[5],
        commentaire: 'Pharmacie de garde'
      },
      {
        id: 'mov_demo_m3',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(-11, 11, 0),
        med: meds[5],
        quantite: 4,
        prac: practitioners[6],
        commentaire: 'Chirurgie implantaire'
      },
      // Remises PLUS TÔT DANS L'ANNÉE (pour Rapport Annuel)
      {
        id: 'mov_demo_y1',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(-45, 9, 40),
        med: meds[0],
        quantite: 12,
        prac: practitioners[0],
        commentaire: 'Lancement campagne cardio Q4'
      },
      {
        id: 'mov_demo_y2',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: isoAtOffset(-75, 15, 15),
        med: meds[2],
        quantite: 10,
        prac: practitioners[1],
        commentaire: 'Journée mondiale du diabète'
      }
    ];

    for (const item of rawMovements) {
      const m = {
        id: item.id,
        typeMouvement: item.typeMouvement,
        dateHeure: item.dateHeure,
        medicamentId: item.med.id,
        medicamentNomSnapshot: `${item.med.nomCommercial} (${item.med.dci} ${item.med.dosage})`,
        medicamentDciSnapshot: item.med.dci,
        medicamentDosageSnapshot: item.med.dosage,
        numeroLot: item.med.numeroLot,
        quantite: item.quantite,
        praticienId: item.prac ? item.prac.id : null,
        praticienNomSnapshot: item.prac ? `${item.prac.titre} ${item.prac.nomComplet}` : null,
        praticienProfessionSnapshot: item.prac ? item.prac.profession : null,
        praticienSpecialiteSnapshot: item.prac ? item.prac.specialite : null,
        praticienLieuExerciceSnapshot: item.prac ? item.prac.lieuExercice : null,
        commentaire: item.commentaire
      };
      await this._putLocal(STORES.MOVEMENTS, m);
    }

    await this._notifySyncChange();
  }
}

window.LaboDB = new LaboDB();
window.LABO_STORES = STORES;
