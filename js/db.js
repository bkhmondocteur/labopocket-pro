/**
 * LaboPocket Pro — Couche Données Offline-First (IndexedDB + Sync Firebase Cloud Firestore)
 * Gère les 4 collections métier :
 *  1. profil_delegue
 *  2. catalogue_medicaments
 *  3. annuaire_praticiens
 *  4. mouvements_stock
 */

const DB_NAME_PREFIX = 'LaboPocketProDB__';
const LEGACY_DB_NAME = 'LaboPocketProDB';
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
    this.dbName = LEGACY_DB_NAME;
    this.tenantId = '';
    this.activeLicense = null;
    this.fbApp = null;
    this.fbAuth = null;
    this.fbFirestore = null;
    this.currentUser = null;
    this.laboratoireId = '';
    this.syncListeners = [];
    this.isSyncing = false;
    this._listenersBound = false;
  }

  _bindNetworkListeners() {
    if (this._listenersBound) return;
    this._listenersBound = true;
    window.addEventListener('online', () => {
      this._notifySyncChange();
      this.flushSyncQueue();
    });
    window.addEventListener('offline', () => {
      this._notifySyncChange();
    });
  }

  /**
   * Initialise ou bascule la base locale isolée pour le couple (Laboratoire, Délégué) licencié.
   * Garantit qu'aucune base d'un délégué ou d'un laboratoire ne se mélange avec un autre.
   */
  async initForLicense(license) {
    if (!license || !license.laboratoireNom || !license.delegueNom) {
      throw new Error('Identité de licence invalide pour initialiser la base isolée.');
    }
    if (!window.LaboLicense || typeof window.LaboLicense.getTenantIdentity !== 'function') {
      throw new Error('Module LaboLicense requis pour le cloisonnement des données.');
    }

    const identity = await window.LaboLicense.getTenantIdentity(license.laboratoireNom, license.delegueNom);

    if (this.db && this.tenantId && this.tenantId !== identity.tenantId) {
      await this.closeSession();
    }

    this.activeLicense = license;
    this.tenantId = identity.tenantId;
    this.dbName = `${DB_NAME_PREFIX}${identity.tenantId}`;
    this.laboratoireId = localStorage.getItem(`lp_lab_id_${identity.tenantId}`) || identity.labSlug;

    this._bindNetworkListeners();
    await this._openIndexedDB(this.dbName);
    await this._migrateFromLegacyDBIfOwner(license, identity);
    await this._ensureDefaultProfile(license);
    await this._purgeLegacyDemoMedicationDB();
    await this._ensureActiveLabAndStampRecords(license, identity);
    await this._initFirebaseFromMeta();
  }

  async init() {
    this._bindNetworkListeners();
    const lic = window.LaboLicense ? await window.LaboLicense.getSavedLicense() : null;
    if (lic) {
      await this.initForLicense(lic);
    }
  }

  async closeSession() {
    if (this.fbAuth && this.currentUser) {
      try {
        await this.fbAuth.signOut();
      } catch (e) {
        // Ignore signOut error on session switch
      }
    }
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.tenantId = '';
    this.dbName = LEGACY_DB_NAME;
    this.activeLicense = null;
    this.currentUser = null;
    this.fbAuth = null;
    this.fbFirestore = null;
    this.laboratoireId = '';
    this.isSyncing = false;
  }

  async _migrateFromLegacyDBIfOwner(license, identity) {
    const done = await this.getById(STORES.META, 'migrated_from_legacy_v1');
    if (done && done.value) return;

    try {
      if (typeof indexedDB.databases === 'function') {
        const dbs = await indexedDB.databases();
        if (!dbs.some((d) => d.name === LEGACY_DB_NAME)) {
          await this._putLocal(STORES.META, { key: 'migrated_from_legacy_v1', value: true });
          return;
        }
      } else {
        await this._putLocal(STORES.META, { key: 'migrated_from_legacy_v1', value: true });
        return;
      }

      const legacyDb = await new Promise((resolve) => {
        const req = indexedDB.open(LEGACY_DB_NAME);
        req.onupgradeneeded = (ev) => {
          ev.target.transaction.abort();
          resolve(null);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      });

      if (!legacyDb) {
        await this._putLocal(STORES.META, { key: 'migrated_from_legacy_v1', value: true });
        return;
      }

      const readLegacy = (storeName) =>
        new Promise((resolve) => {
          if (!legacyDb.objectStoreNames.contains(storeName)) return resolve([]);
          const tx = legacyDb.transaction(storeName, 'readonly');
          const r = tx.objectStore(storeName).getAll();
          r.onsuccess = () => resolve(r.result || []);
          r.onerror = () => resolve([]);
        });

      const legacyProfiles = await readLegacy(STORES.PROFILE);
      const lp = legacyProfiles[0];
      const norm = window.LaboLicense.normalizeText;

      // Ne migrer QUE si l'ancienne base appartenait exactement au même couple (Laboratoire, Délégué)
      if (lp && norm(lp.laboratoireNom) === identity.normalizedLab && norm(lp.nomComplet) === identity.normalizedDelegate) {
        const [labs, refs, meds, pracs, movs] = await Promise.all([
          readLegacy(STORES.LABS),
          readLegacy(STORES.LAB_CATALOG),
          readLegacy(STORES.MEDICATIONS),
          readLegacy(STORES.PRACTITIONERS),
          readLegacy(STORES.MOVEMENTS)
        ]);

        const legacyDemoMedIds = new Set([
          'med_cardioval', 'med_amoxipro', 'med_diabnorm', 'med_algikalm',
          'med_gastrozen', 'med_dentasept', 'med_bronchovital'
        ]);
        const legacyDemoRefIds = new Set(['ref_1', 'ref_2', 'ref_3', 'ref_4', 'ref_5', 'ref_6']);
        const legacyDemoLabIds = new Set(['lab_medipharma', 'lab_sanofi']);

        await this._putLocal(STORES.PROFILE, { ...lp, tenantId: identity.tenantId });
        for (const l of labs) {
          if (!legacyDemoLabIds.has(l.id)) await this._putLocal(STORES.LABS, { ...l, tenantId: identity.tenantId });
        }
        for (const r of refs) {
          if (!legacyDemoRefIds.has(r.id)) await this._putLocal(STORES.LAB_CATALOG, { ...r, tenantId: identity.tenantId });
        }
        for (const m of meds) {
          if (!legacyDemoMedIds.has(m.id)) await this._putLocal(STORES.MEDICATIONS, { ...m, tenantId: identity.tenantId });
        }
        for (const p of pracs) {
          await this._putLocal(STORES.PRACTITIONERS, { ...p, tenantId: identity.tenantId });
        }
        for (const mov of movs) {
          if (!mov.id?.startsWith('mov_demo_')) {
            await this._putLocal(STORES.MOVEMENTS, { ...mov, tenantId: identity.tenantId });
          }
        }
      }

      legacyDb.close();
    } catch (e) {
      // Ne bloque jamais l'ouverture d'une base neuve isolée
    }

    await this._putLocal(STORES.META, { key: 'migrated_from_legacy_v1', value: true });
  }

  async _ensureActiveLabAndStampRecords(license, identity) {
    let labs = await this.getLaboratories();
    let activeId = await this.getActiveLaboratoryId();

    if (!activeId || !labs.some((l) => l.id === activeId)) {
      const match = labs.find(
        (l) => window.LaboLicense.normalizeText(l.nom) === identity.normalizedLab
      );
      if (match) {
        activeId = match.id;
      } else {
        const created = await this.saveLaboratory({ nom: license.laboratoireNom });
        activeId = created.id;
        labs = await this.getLaboratories();
      }
      await this._putLocal(STORES.META, { key: 'active_lab_id', value: activeId });
    }

    const activeLab = labs.find((l) => l.id === activeId);
    const activeLabName = activeLab ? activeLab.nom : license.laboratoireNom;
    const labIdentity = await window.LaboLicense.getTenantIdentity(activeLabName, license.delegueNom);
    this.laboratoireId = labIdentity.labSlug;
    localStorage.setItem(`lp_lab_id_${this.tenantId}`, this.laboratoireId);

    // Rattache d'éventuels anciens enregistrements sans laboId au laboratoire actif de cette session
    const stamped = await this.getById(STORES.META, 'stamped_lab_scope_v1');
    if (!stamped || !stamped.value) {
      for (const storeName of [STORES.MEDICATIONS, STORES.PRACTITIONERS, STORES.MOVEMENTS]) {
        const items = await this.getAll(storeName);
        for (const item of items) {
          if (!item.laboId || !item.tenantId) {
            await this._putLocal(storeName, {
              ...item,
              laboId: item.laboId || activeId,
              laboNom: item.laboNom || activeLabName,
              tenantId: this.tenantId
            });
          }
        }
      }
      await this._putLocal(STORES.META, { key: 'stamped_lab_scope_v1', value: true });
    }
  }

  /**
   * Supprime une seule fois d'éventuelles données médicamenteuses de démonstration héritées
   * afin de laisser chaque laboratoire libre d'importer ou saisir ses propres médicaments.
   */
  async _purgeLegacyDemoMedicationDB() {
    const done = await this.getById(STORES.META, 'purged_legacy_med_db_v1');
    if (done && done.value) return;

    const legacyMedIds = [
      'med_cardioval',
      'med_amoxipro',
      'med_diabnorm',
      'med_algikalm',
      'med_gastrozen',
      'med_dentasept',
      'med_bronchovital'
    ];
    const legacyRefIds = ['ref_1', 'ref_2', 'ref_3', 'ref_4', 'ref_5', 'ref_6'];
    const legacyLabIds = ['lab_medipharma', 'lab_sanofi'];

    for (const id of legacyMedIds) {
      await this._deleteLocal(STORES.MEDICATIONS, id);
      await this._deleteLocal(STORES.SYNC_QUEUE, `${STORES.MEDICATIONS}__${id}`);
    }
    for (const id of legacyRefIds) {
      await this._deleteLocal(STORES.LAB_CATALOG, id);
      await this._deleteLocal(STORES.SYNC_QUEUE, `${STORES.LAB_CATALOG}__${id}`);
    }
    for (const id of legacyLabIds) {
      await this._deleteLocal(STORES.LABS, id);
      await this._deleteLocal(STORES.SYNC_QUEUE, `${STORES.LABS}__${id}`);
    }

    const movements = await this.getAll(STORES.MOVEMENTS);
    for (const mov of movements) {
      if (mov.id && mov.id.startsWith('mov_demo_')) {
        await this._deleteLocal(STORES.MOVEMENTS, mov.id);
        await this._deleteLocal(STORES.SYNC_QUEUE, `${STORES.MOVEMENTS}__${mov.id}`);
      }
    }

    const activeMeta = await this.getById(STORES.META, 'active_lab_id');
    if (activeMeta && legacyLabIds.includes(activeMeta.value)) {
      await this._putLocal(STORES.META, { key: 'active_lab_id', value: '' });
    }

    await this._putLocal(STORES.META, { key: 'purged_legacy_med_db_v1', value: true });
  }

  _openIndexedDB(dbName = this.dbName || LEGACY_DB_NAME) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, DB_VERSION);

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

  async _ensureDefaultProfile(license = this.activeLicense) {
    const profiles = await this.getAll(STORES.PROFILE);
    if (profiles.length === 0) {
      await this._putLocal(STORES.PROFILE, {
        ...DEFAULT_PROFILE,
        ...(license ? { laboratoireNom: license.laboratoireNom, nomComplet: license.delegueNom } : {}),
        tenantId: this.tenantId
      });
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
      tenantId: this.tenantId,
      updatedAt: new Date().toISOString()
    };
    await this._putLocal(storeName, enriched);
    await this._enqueueSync(storeName, 'upsert', enriched.id, enriched);
    this.flushSyncQueue();
    return enriched;
  }

  async _enqueueSync(storeName, operation, docId, payload) {
    if (storeName === STORES.SYNC_QUEUE || storeName === STORES.META || storeName === STORES.LOCAL_BACKUPS) return;
    let labSlug = this.laboratoireId;
    if (payload && payload.laboNom && window.LaboLicense?.getTenantIdentity) {
      const idn = await window.LaboLicense.getTenantIdentity(payload.laboNom, this.activeLicense?.delegueNom || '');
      labSlug = idn.labSlug;
    }
    const queueItem = {
      id: `${storeName}__${docId}`,
      storeName,
      operation,
      docId,
      labSlug,
      tenantId: this.tenantId,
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

  // ==================== API MÉTIER : CATALOGUE MÉDICAMENTS (CLOISONNÉ PAR LABO) ====================

  async getMedications(laboId = null) {
    const targetLabId = laboId !== null ? laboId : await this.getActiveLaboratoryId();
    if (!targetLabId) return [];
    const list = await this.getAll(STORES.MEDICATIONS);
    return list
      .filter((m) => m.laboId === targetLabId)
      .sort((a, b) => a.nomCommercial.localeCompare(b.nomCommercial, 'fr'));
  }

  buildMedicationSnapshotName(med) {
    const details = [med.dci, med.dosage].filter(Boolean).join(' ').trim();
    return details ? `${med.nomCommercial} (${details})` : med.nomCommercial;
  }

  async findMedicationByBarcode(code, laboId = null) {
    if (!code) return null;
    const clean = String(code).trim();
    const all = await this.getMedications(laboId);
    // Correspondance exacte ou inclusion dans un DataMatrix GS1 / QR Code uniquement dans le laboratoire actif
    return (
      all.find((m) => m.codeBarre && m.codeBarre.trim() === clean) ||
      all.find((m) => m.codeBarre && clean.includes(m.codeBarre.trim())) ||
      all.find((m) => m.codeBarre && clean.length >= 6 && m.codeBarre.trim().includes(clean)) ||
      null
    );
  }

  async saveMedication(medData) {
    const laboId = (medData.laboId || '').trim() || (await this.getActiveLaboratoryId());
    if (!laboId) throw new Error('Aucun laboratoire actif sélectionné.');
    let laboNom = (medData.laboNom || '').trim();
    if (!laboNom) {
      const lab = await this.getById(STORES.LABS, laboId);
      if (lab) laboNom = lab.nom;
    }

    const record = {
      id: medData.id || this.generateId('med'),
      laboId,
      laboNom,
      refId: (medData.refId || '').trim(),
      nomCommercial: (medData.nomCommercial || '').trim(),
      dci: (medData.dci || '').trim(),
      dosage: (medData.dosage || '').trim(),
      formeGalenique: (medData.formeGalenique || 'Comprimé').trim(),
      conditionnement: (medData.conditionnement || '').trim(),
      codeBarre: (medData.codeBarre || '').trim(),
      numeroLot: (medData.numeroLot || '').trim(),
      datePeremption: medData.datePeremption || '',
      quantiteStockActuel: Math.max(0, Number(medData.quantiteStockActuel) || 0),
      seuilAlerteStock: Math.max(1, Number(medData.seuilAlerteStock) || 10)
    };
    return this._saveWithSync(STORES.MEDICATIONS, record);
  }

  async deleteMedication(id) {
    await this._deleteLocal(STORES.MEDICATIONS, id);
    await this._enqueueSync(STORES.MEDICATIONS, 'delete', id, { id });
  }

  /**
   * Enregistre un approvisionnement laboratoire (ENTREE_LABO) ou un retour périmé (PERIME_RETOUR).
   */
  async recordStockMovement({ medicamentId, typeMouvement, quantite, numeroLot, datePeremption, commentaire }) {
    const activeLabId = await this.getActiveLaboratoryId();
    const med = await this.getById(STORES.MEDICATIONS, medicamentId);
    if (!med) {
      throw new Error('Médicament introuvable dans le catalogue.');
    }
    if (activeLabId && med.laboId && med.laboId !== activeLabId) {
      throw new Error('Action bloquée : ce médicament appartient à un autre laboratoire.');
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
      laboId: updatedMed.laboId,
      laboNom: updatedMed.laboNom,
      typeMouvement,
      dateHeure: new Date().toISOString(),
      medicamentId: updatedMed.id,
      medicamentNomSnapshot: this.buildMedicationSnapshotName(updatedMed),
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

  // ==================== API MÉTIER : ANNUAIRE PRATICIENS (CLOISONNÉ PAR LABO) ====================

  async getPractitioners(laboId = null) {
    const targetLabId = laboId !== null ? laboId : await this.getActiveLaboratoryId();
    if (!targetLabId) return [];
    const list = await this.getAll(STORES.PRACTITIONERS);
    return list
      .filter((p) => p.laboId === targetLabId)
      .sort((a, b) => a.nomComplet.localeCompare(b.nomComplet, 'fr'));
  }

  async savePractitioner(pracData) {
    const allowedProfessions = ['Médecin', 'Pharmacien', 'Dentiste'];
    const profession = allowedProfessions.includes(pracData.profession) ? pracData.profession : 'Médecin';
    const laboId = (pracData.laboId || '').trim() || (await this.getActiveLaboratoryId());
    if (!laboId) throw new Error('Aucun laboratoire actif sélectionné.');
    let laboNom = (pracData.laboNom || '').trim();
    if (!laboNom) {
      const lab = await this.getById(STORES.LABS, laboId);
      if (lab) laboNom = lab.nom;
    }

    const record = {
      id: pracData.id || this.generateId('prac'),
      laboId,
      laboNom,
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

  // ==================== API MÉTIER : DISTRIBUTION / REMISE (CLOISONNÉE PAR LABO) ====================

  async getMovements(laboId = null) {
    const targetLabId = laboId !== null ? laboId : await this.getActiveLaboratoryId();
    if (!targetLabId) return [];
    const list = await this.getAll(STORES.MOVEMENTS);
    return list
      .filter((m) => m.laboId === targetLabId)
      .sort((a, b) => new Date(b.dateHeure) - new Date(a.dateHeure));
  }

  /**
   * Validation atomique d'une remise multi-produits à un praticien.
   * Vérifie l'appartenance au même laboratoire actif et le stock disponible avant de débiter.
   */
  async recordDistribution({ praticienId, items, commentaire }) {
    const activeLabId = await this.getActiveLaboratoryId();
    const practitioner = await this.getById(STORES.PRACTITIONERS, praticienId);
    if (!practitioner) {
      throw new Error('Veuillez sélectionner un praticien valide.');
    }
    if (activeLabId && practitioner.laboId && practitioner.laboId !== activeLabId) {
      throw new Error('Action bloquée : ce praticien appartient à un autre laboratoire.');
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
      if (activeLabId && med.laboId && med.laboId !== activeLabId) {
        throw new Error(`Action bloquée : ${med.nomCommercial} appartient à un autre laboratoire.`);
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
        laboId: med.laboId || activeLabId,
        laboNom: med.laboNom || '',
        typeMouvement: 'REMISE_PRATICIEN',
        dateHeure: nowIso,
        medicamentId: med.id,
        medicamentNomSnapshot: this.buildMedicationSnapshotName(med),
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
        if (window.LaboLicense?.getTenantIdentity) {
          const idn = await window.LaboLicense.getTenantIdentity(lab.nom, profile.nomComplet);
          this.laboratoireId = idn.labSlug;
          if (this.tenantId) localStorage.setItem(`lp_lab_id_${this.tenantId}`, this.laboratoireId);
        }
      }
    }
  }

  async saveLaboratory({ id, nom, code, notes }) {
    const cleanName = (nom || '').trim();
    if (!cleanName) throw new Error('Le nom du laboratoire est requis.');
    const record = {
      id: id || this.generateId('lab'),
      tenantId: this.tenantId,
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
    const [refs, meds, pracs, movs] = await Promise.all([
      this.getLabCatalog(laboId),
      this.getAll(STORES.MEDICATIONS),
      this.getAll(STORES.PRACTITIONERS),
      this.getAll(STORES.MOVEMENTS)
    ]);
    for (const item of refs) {
      await this._deleteLocal(STORES.LAB_CATALOG, item.id);
    }
    for (const med of meds) {
      if (med.laboId === laboId) await this._deleteLocal(STORES.MEDICATIONS, med.id);
    }
    for (const p of pracs) {
      if (p.laboId === laboId) await this._deleteLocal(STORES.PRACTITIONERS, p.id);
    }
    for (const m of movs) {
      if (m.laboId === laboId) await this._deleteLocal(STORES.MOVEMENTS, m.id);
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

  async saveLabCatalogItem(item, { syncToStock = true } = {}) {
    if (!item.laboId) throw new Error('Laboratoire non sélectionné.');
    const cleanName = (item.nomCommercial || '').trim();
    if (!cleanName) throw new Error('Le nom du médicament est requis.');

    const hasExplicitQty = item.quantite !== undefined && item.quantite !== null && String(item.quantite).trim() !== '';
    const parsedQty = hasExplicitQty ? Math.max(0, Math.floor(Number(item.quantite)) || 0) : null;

    const record = {
      id: item.id || this.generateId('refmed'),
      laboId: item.laboId,
      nomCommercial: cleanName,
      dci: (item.dci || '').trim(),
      dosage: (item.dosage || '').trim(),
      formeGalenique: (item.formeGalenique || 'Comprimé').trim(),
      conditionnement: (item.conditionnement || '').trim(),
      datePeremption: (item.datePeremption || '').trim(),
      numeroLot: (item.numeroLot || '').trim(),
      codeBarre: (item.codeBarre || '').trim(),
      quantite: parsedQty,
      seuilAlerteStock: Math.max(1, Number(item.seuilAlerteStock) || 10)
    };
    await this._putLocal(STORES.LAB_CATALOG, record);

    if (syncToStock) {
      await this._syncLabItemToStock(record);
    }
    return record;
  }

  async _syncLabItemToStock(refRecord) {
    const lab = await this.getById(STORES.LABS, refRecord.laboId);
    const allMeds = await this.getAll(STORES.MEDICATIONS);
    const refLot = (refRecord.numeroLot || '').toLowerCase();
    const refCode = (refRecord.codeBarre || '').trim();
    const refName = (refRecord.nomCommercial || '').toLowerCase();

    const match = allMeds.find((m) => {
      if (m.refId && m.refId === refRecord.id) return true;
      if ((m.laboId || '') !== refRecord.laboId) return false;
      const mLot = (m.numeroLot || '').toLowerCase();
      if (refLot) {
        return mLot === refLot && ((refCode && m.codeBarre === refCode) || (m.nomCommercial || '').toLowerCase() === refName);
      }
      return !mLot && ((refCode && m.codeBarre === refCode) || (m.nomCommercial || '').toLowerCase() === refName);
    });

    const targetQty =
      refRecord.quantite !== null && refRecord.quantite !== undefined
        ? refRecord.quantite
        : match
        ? match.quantiteStockActuel
        : 0;

    const savedMed = await this.saveMedication({
      ...(match || {}),
      id: match ? match.id : undefined,
      laboId: refRecord.laboId,
      laboNom: lab ? lab.nom : match?.laboNom || '',
      refId: refRecord.id,
      nomCommercial: refRecord.nomCommercial,
      dci: refRecord.dci,
      dosage: refRecord.dosage,
      formeGalenique: refRecord.formeGalenique,
      conditionnement: refRecord.conditionnement,
      datePeremption: refRecord.datePeremption || match?.datePeremption || '',
      numeroLot: refRecord.numeroLot || match?.numeroLot || '',
      codeBarre: refRecord.codeBarre || match?.codeBarre || '',
      seuilAlerteStock: refRecord.seuilAlerteStock,
      quantiteStockActuel: targetQty
    });

    if (!match && targetQty > 0) {
      await this._saveWithSync(STORES.MOVEMENTS, {
        id: this.generateId('mov'),
        laboId: savedMed.laboId,
        laboNom: savedMed.laboNom,
        typeMouvement: 'ENTREE_LABO',
        dateHeure: new Date().toISOString(),
        medicamentId: savedMed.id,
        medicamentNomSnapshot: this.buildMedicationSnapshotName(savedMed),
        medicamentDciSnapshot: savedMed.dci,
        medicamentDosageSnapshot: savedMed.dosage,
        numeroLot: savedMed.numeroLot,
        quantite: targetQty,
        praticienId: null,
        praticienNomSnapshot: null,
        praticienProfessionSnapshot: null,
        praticienSpecialiteSnapshot: null,
        praticienLieuExerciceSnapshot: null,
        commentaire: `Dotation initiale (${lab ? lab.nom : 'Catalogue laboratoire'})`
      });
    }
    return savedMed;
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
      const allMeds = await this.getAll(STORES.MEDICATIONS);
      for (const med of allMeds) {
        if (med.laboId === laboId) {
          await this._deleteLocal(STORES.MEDICATIONS, med.id);
        }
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
      const lot = (raw.numeroLot || '').trim();

      const match = current.find((c) => {
        const cLot = (c.numeroLot || '').trim();
        if (lot || cLot) {
          return (
            cLot.toLowerCase() === lot.toLowerCase() &&
            ((barcode && c.codeBarre === barcode) || c.nomCommercial.toLowerCase() === nom.toLowerCase())
          );
        }
        return (
          (barcode && c.codeBarre && c.codeBarre === barcode) ||
          (c.nomCommercial.toLowerCase() === nom.toLowerCase() && (c.dosage || '').toLowerCase() === dosage.toLowerCase())
        );
      });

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

  async importPractitioners(rows, { replace = false, laboId = null } = {}) {
    const targetLabId = laboId || (await this.getActiveLaboratoryId());
    if (!targetLabId) throw new Error('Veuillez sélectionner ou créer un laboratoire actif avant d’importer des praticiens.');

    if (replace) {
      // Supprime UNIQUEMENT les praticiens du laboratoire actif (jamais ceux d'un autre labo)
      const allPracs = await this.getAll(STORES.PRACTITIONERS);
      for (const p of allPracs) {
        if (p.laboId === targetLabId) {
          await this._deleteLocal(STORES.PRACTITIONERS, p.id);
        }
      }
    }

    const current = await this.getPractitioners(targetLabId);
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
        laboId: targetLabId,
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

    const profile = profil_delegue[0] || DEFAULT_PROFILE;

    return JSON.stringify(
      {
        app: 'LaboPocket Pro',
        formatVersion: 3,
        tenantId: this.tenantId,
        laboratoireNom: this.activeLicense?.laboratoireNom || profile.laboratoireNom || '',
        delegueNom: this.activeLicense?.delegueNom || profile.nomComplet || '',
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

    // Contrôle strict d'étanchéité : empêcher la restauration d'une sauvegarde d'un autre délégué ou d'un autre laboratoire
    const norm = window.LaboLicense?.normalizeText || ((v) => String(v || '').trim().toUpperCase());
    if (this.tenantId) {
      if (data.tenantId && data.tenantId !== this.tenantId) {
        throw new Error(
          `Restauration bloquée : cette sauvegarde appartient à « ${data.delegueNom || 'Autre délégué'} — ${data.laboratoireNom || 'Autre laboratoire'} » et ne peut pas être mélangée avec votre session actuelle.`
        );
      }
      if (!data.tenantId && Array.isArray(data.profil_delegue) && data.profil_delegue[0]) {
        const bp = data.profil_delegue[0];
        const curLab = this.activeLicense?.laboratoireNom || '';
        const curDel = this.activeLicense?.delegueNom || '';
        if ((curLab && norm(bp.laboratoireNom) !== norm(curLab)) || (curDel && norm(bp.nomComplet) !== norm(curDel))) {
          throw new Error(
            `Restauration bloquée : sauvegarde destinée à « ${bp.nomComplet || '?'} — ${bp.laboratoireNom || '?'} ».`
          );
        }
      }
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

    const fallbackLabId = data.activeLabId || (await this.getActiveLaboratoryId());

    if (Array.isArray(data.profil_delegue) && data.profil_delegue.length > 0 && !merge) {
      await this._putLocal(STORES.PROFILE, { ...data.profil_delegue[0], tenantId: this.tenantId });
    }
    if (Array.isArray(data.laboratoires)) {
      for (const lab of data.laboratoires) await this._putLocal(STORES.LABS, { ...lab, tenantId: this.tenantId });
    }
    if (Array.isArray(data.referentiel_medicaments)) {
      for (const ref of data.referentiel_medicaments) {
        await this._putLocal(STORES.LAB_CATALOG, { ...ref, laboId: ref.laboId || fallbackLabId, tenantId: this.tenantId });
      }
    }
    if (Array.isArray(data.catalogue_medicaments)) {
      for (const med of data.catalogue_medicaments) {
        await this._putLocal(STORES.MEDICATIONS, { ...med, laboId: med.laboId || fallbackLabId, tenantId: this.tenantId });
      }
    }
    if (Array.isArray(data.annuaire_praticiens)) {
      for (const p of data.annuaire_praticiens) {
        await this._putLocal(STORES.PRACTITIONERS, { ...p, laboId: p.laboId || fallbackLabId, tenantId: this.tenantId });
      }
    }
    if (Array.isArray(data.mouvements_stock)) {
      for (const mov of data.mouvements_stock) {
        await this._putLocal(STORES.MOVEMENTS, { ...mov, laboId: mov.laboId || fallbackLabId, tenantId: this.tenantId });
      }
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

    const defaultSlug = this.laboratoireId || 'labo-isolated';
    this.laboratoireId = (laboratoireId || '').trim() || defaultSlug;
    if (this.tenantId) {
      localStorage.setItem(`lp_lab_id_${this.tenantId}`, this.laboratoireId);
    }

    if (persist) {
      await this._putLocal(STORES.META, {
        key: 'firebase_config',
        value: configObj,
        laboratoireId: this.laboratoireId,
        tenantId: this.tenantId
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

    this.fbAuth.onAuthStateChanged(async (user) => {
      if (user && this.db) {
        const bound = await this.getById(STORES.META, 'bound_firebase_uid');
        if (bound && bound.value && bound.value !== user.uid) {
          this.currentUser = null;
          await this._notifySyncChange();
          return;
        }
      }
      this.currentUser = user;
      await this._notifySyncChange();
      if (user && navigator.onLine) {
        this.flushSyncQueue();
      }
    });

    await this._notifySyncChange();
  }

  async _assertAndBindFirebaseUid(user) {
    if (!user || !this.db) return;
    const bound = await this.getById(STORES.META, 'bound_firebase_uid');
    if (bound && bound.value && bound.value !== user.uid) {
      await this.fbAuth.signOut();
      this.currentUser = null;
      await this._notifySyncChange();
      throw new Error(
        'Compte Firebase refusé : cette base locale est déjà liée à un autre compte délégué. Utilisez « Changer de licence » pour ouvrir la session d’un autre délégué.'
      );
    }
    if (!bound || !bound.value) {
      await this._putLocal(STORES.META, { key: 'bound_firebase_uid', value: user.uid });
    }
  }

  async signInFirebase(email, password) {
    if (!this.fbAuth) throw new Error('Veuillez d’abord enregistrer la configuration Firebase.');
    const cred = await this.fbAuth.signInWithEmailAndPassword(email.trim(), password);
    await this._assertAndBindFirebaseUid(cred.user);
    this.currentUser = cred.user;
    await this._notifySyncChange();
    await this.flushSyncQueue();
    return cred.user;
  }

  async registerFirebase(email, password) {
    if (!this.fbAuth) throw new Error('Veuillez d’abord enregistrer la configuration Firebase.');
    const cred = await this.fbAuth.createUserWithEmailAndPassword(email.trim(), password);
    await this._assertAndBindFirebaseUid(cred.user);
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
    const storeList = [
      STORES.PROFILE,
      STORES.LABS,
      STORES.LAB_CATALOG,
      STORES.MEDICATIONS,
      STORES.PRACTITIONERS,
      STORES.MOVEMENTS
    ];
    for (const storeName of storeList) {
      const items = await this.getAll(storeName);
      for (const item of items) {
        await this._enqueueSync(storeName, 'upsert', item.id, item);
      }
    }
  }

  /**
   * Synchronise les opérations en attente vers Cloud Firestore dès que la connexion est rétablie.
   * Structure strictement cloisonnée par laboratoireId (slug unique) et delegueId (UID Auth) + tenantId.
   */
  async flushSyncQueue() {
    if (this.isSyncing || !navigator.onLine || !this.fbFirestore || !this.currentUser || !this.db) {
      return { synced: 0 };
    }

    const bound = await this.getById(STORES.META, 'bound_firebase_uid');
    if (bound && bound.value && bound.value !== this.currentUser.uid) {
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
        if (item.tenantId && this.tenantId && item.tenantId !== this.tenantId) {
          // Sécurité : ignorer et purger toute entrée étrangère à ce tenant
          await this._deleteLocal(STORES.SYNC_QUEUE, item.id);
          continue;
        }
        const targetLabSlug = item.labSlug || this.laboratoireId;
        const docRef = this.fbFirestore
          .collection('laboratoires')
          .doc(targetLabSlug)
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
              laboratoireId: targetLabSlug,
              tenantId: this.tenantId,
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

  // ==================== RÉINITIALISATION DE LA BASE LOCALE ====================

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
    if (lic && lic.laboratoireNom) {
      const createdLab = await this.saveLaboratory({ nom: lic.laboratoireNom });
      await this.setActiveLaboratoryId(createdLab.id);
    }
    await this._notifySyncChange();
  }
}

window.LaboDB = new LaboDB();
window.LABO_STORES = STORES;
