/**
 * LaboPocket Pro — Couche Données Offline-First (IndexedDB + Sync Firebase Cloud Firestore)
 * Gère les 4 collections métier :
 *  1. profil_delegue
 *  2. catalogue_medicaments
 *  3. annuaire_praticiens
 *  4. mouvements_stock
 */

const DB_NAME = 'LaboPocketProDB';
const DB_VERSION = 1;

const STORES = {
  PROFILE: 'profil_delegue',
  MEDICATIONS: 'catalogue_medicaments',
  PRACTITIONERS: 'annuaire_praticiens',
  MOVEMENTS: 'mouvements_stock',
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
      };

      request.onsuccess = () => {
        this.db = request.result;
        resolve();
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

    return createdMovements;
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
      this._clearStore(STORES.SYNC_QUEUE)
    ]);
    await this._putLocal(STORES.PROFILE, { ...DEFAULT_PROFILE });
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

    const profile = {
      id: 'default_delegate',
      nomComplet: 'Dr. Sami Ben Mansour',
      matricule: 'MP-2026-042',
      laboratoireNom: 'Laboratoires MEDIPHARMA',
      zoneGeographique: 'Grand Tunis — Ariane & Centre',
      telephone: '+216 98 412 500',
      email: 's.benmansour@medipharma-lab.com',
      signatureBase64: ''
    };
    await this._putLocal(STORES.PROFILE, profile);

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
