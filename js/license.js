/**
 * LaboPocket Pro — Service de Licence Cryptographique & Essai Gratuit 3 mois
 * - Accès libre 3 mois (90 jours) enregistré dans Firebase RTDB (docpocket_licenses_registry)
 * - Clés complètes au format LBP-XXXX-YYYY-ZZZZ-WWWW liées à (Laboratoire, Délégué)
 * - Contrôle distant révocation / modification d'échéance + déconnexion automatique à expiration
 */

(function (global) {
  'use strict';

  const LICENSE_SALT = 'LABOPOCKET_PRO_TUNISIE_2026_SECURE_SALT';
  const STORAGE_KEY = 'labopocket_pro_license_v1';
  const LAST_IDENTITY_KEY = 'labopocket_last_identity_v1';
  const TRIAL_GUARD_PREFIX = 'labopocket_trial_guard_v1_';

  const FIREBASE_RTDB_URL = 'https://docpocket-rdv-default-rtdb.europe-west1.firebasedatabase.app';
  const REGISTRY_NODE = 'docpocket_licenses_registry';
  const TRIAL_DURATION_DAYS = 90;
  const EDITOR_SMS_PHONE = '+21653573117';

  /**
   * Implémentation SHA-256 pure JS (garantit le fonctionnement même hors contexte sécurisé / file://).
   */
  function sha256PureJs(ascii) {
    function rightRotate(value, amount) {
      return (value >>> amount) | (value << (32 - amount));
    }

    const mathPow = Math.pow;
    const maxWord = mathPow(2, 32);
    let result = '';
    const words = [];
    const asciiBitLength = ascii.length * 8;

    const hash = (sha256PureJs.h = sha256PureJs.h || []);
    const k = (sha256PureJs.k = sha256PureJs.k || []);
    let primeCounter = k.length;

    const isComposite = {};
    for (let candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (let i = 0; i < 313; i += candidate) {
          isComposite[i] = candidate;
        }
        hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
      }
    }

    ascii += '\x80';
    while ((ascii.length % 64) - 56) ascii += '\x00';
    for (let i = 0; i < ascii.length; i++) {
      const j = ascii.charCodeAt(i);
      if (j >> 8) return '';
      words[i >> 2] |= j << (((3 - i) % 4) * 8);
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;

    const h = hash.slice(0, 8);
    for (let j = 0; j < words.length; ) {
      const w = words.slice(j, (j += 16));
      const oldHash = h.slice(0);

      for (let i = 0; i < 64; i++) {
        const w15 = w[i - 15];
        const w2 = w[i - 2];
        const a = h[0];
        const e = h[4];
        const temp1 =
          h[7] +
          (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
          ((e & h[5]) ^ (~e & h[6])) +
          k[i] +
          (w[i] =
            i < 16
              ? w[i]
              : (w[i - 16] +
                  (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                  w[i - 7] +
                  (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
                0);
        const temp2 =
          (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
          ((a & h[1]) ^ (a & h[2]) ^ (h[1] & h[2]));

        h[7] = h[6];
        h[6] = h[5];
        h[5] = h[4];
        h[4] = (h[3] + temp1) | 0;
        h[3] = h[2];
        h[2] = h[1];
        h[1] = h[0];
        h[0] = (temp1 + temp2) | 0;
      }

      for (let i = 0; i < 8; i++) {
        h[i] = (h[i] + oldHash[i]) | 0;
      }
    }

    for (let i = 0; i < 8; i++) {
      for (let j = 3; j + 1; j--) {
        const b = (h[i] >> (j * 8)) & 255;
        result += (b < 16 ? '0' : '') + b.toString(16);
      }
    }
    return result.toUpperCase();
  }

  async function sha256Hex(text) {
    const utf8Bytes = new TextEncoder().encode(text);
    if (global.crypto && global.crypto.subtle) {
      try {
        const buf = await global.crypto.subtle.digest('SHA-256', utf8Bytes);
        return Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
          .toUpperCase();
      } catch (e) {
        // Fallback pure JS ci-dessous
      }
    }
    let binStr = '';
    for (let i = 0; i < utf8Bytes.length; i++) {
      binStr += String.fromCharCode(utf8Bytes[i]);
    }
    return sha256PureJs(binStr);
  }

  function normalizeText(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[\u2018\u2019`]/g, "'")
      .replace(/[\u2010-\u2015\u2212]/g, '-')
      .replace(/[.,;:]+/g, ' ')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, ' ');
  }

  function formatDisplayLab(value) {
    return String(value || '').trim().replace(/\s+/g, ' ');
  }

  function formatDisplayDelegate(value) {
    return String(value || '').trim().replace(/\s+/g, ' ');
  }

  function normalizePhone(value) {
    return String(value || '').trim().replace(/\s+/g, ' ');
  }

  function isValidPhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.length >= 6;
  }

  function normalizeKeyInput(key) {
    const clean = String(key || '')
      .trim()
      .toUpperCase()
      .replace(/[\u2010-\u2015\u2212]/g, '-')
      .replace(/[\s\u00A0\u200B-\u200D\uFEFF]+/g, '');
    if (clean.startsWith('GRATUIT-LBP-')) {
      return clean;
    }
    const rawHex = clean.replace(/^LBP-?/, '').replace(/-/g, '');
    if (/^[A-F0-9]{16}$/.test(rawHex)) {
      return `LBP-${rawHex.slice(0, 4)}-${rawHex.slice(4, 8)}-${rawHex.slice(8, 12)}-${rawHex.slice(12, 16)}`;
    }
    return clean;
  }

  function isValidFormat(key) {
    const clean = normalizeKeyInput(key);
    return (
      /^LBP-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/.test(clean) ||
      /^GRATUIT-LBP-[A-F0-9]{8,32}$/.test(clean)
    );
  }

  function cleanFirebaseKey(key) {
    return String(key || '').replace(/[^a-zA-Z0-9]/g, '_');
  }

  function trialKeyForTenant(tenantId) {
    return `GRATUIT-LBP-${String(tenantId || '').toUpperCase()}`;
  }

  function parseExpiryUtc(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return new Date(raw);
    }
    const s = String(raw || '').trim();
    if (!s || s.toLowerCase() === 'lifetime' || s.toLowerCase() === 'illimitée') return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      return new Date(`${s}T23:59:59.000Z`);
    }
    const dt = new Date(s);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  function formatExpiryFr(raw) {
    const dt = parseExpiryUtc(raw);
    return dt ? dt.toLocaleDateString('fr-FR') : 'Illimitée';
  }

  function computeTrialExpiry(days = TRIAL_DURATION_DAYS) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + days);
    const isoDate = d.toISOString().slice(0, 10);
    return {
      expiryDate: isoDate,
      expiresAt: `${isoDate}T23:59:59.000Z`
    };
  }

  function isLicenseExpired(license) {
    if (!license) return true;
    const status = String(license.status || 'active').toLowerCase();
    if (status === 'revoked') return true;
    const dt = parseExpiryUtc(license.expiresAt || license.expiryDate);
    if (!dt) return false;
    return dt.getTime() <= Date.now();
  }

  function getRemainingDays(license) {
    if (!license) return 0;
    const dt = parseExpiryUtc(license.expiresAt || license.expiryDate);
    if (!dt) return null;
    const diff = dt.getTime() - Date.now();
    return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
  }

  async function computeLicenseKey(labName, delegateName) {
    const cleanLab = normalizeText(labName);
    const cleanDelegate = normalizeText(delegateName);
    const raw = `${cleanLab}|${cleanDelegate}|${LICENSE_SALT}`;
    const digest = await sha256Hex(raw);
    return `LBP-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}`;
  }

  async function computeLegacyKey(labName, delegateName) {
    const cleanLab = String(labName || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const cleanDel = String(delegateName || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const digest = await sha256Hex(`${cleanLab}|${cleanDel}|${LICENSE_SALT}`);
    return `LBP-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}`;
  }

  function saveLastIdentity({ laboratoireNom, delegueNom, telephone, licenseKey, expiresAt, reason }) {
    try {
      localStorage.setItem(
        LAST_IDENTITY_KEY,
        JSON.stringify({
          laboratoireNom: formatDisplayLab(laboratoireNom),
          delegueNom: formatDisplayDelegate(delegueNom),
          telephone: normalizePhone(telephone),
          licenseKey: licenseKey || '',
          expiresAt: expiresAt || '',
          reason: reason || '',
          savedAt: new Date().toISOString()
        })
      );
    } catch (e) {
      // Ignore storage error
    }
  }

  function getLastIdentity() {
    try {
      const raw = localStorage.getItem(LAST_IDENTITY_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function getLocalTrialGuard(tenantId) {
    if (!tenantId) return null;
    try {
      const raw = localStorage.getItem(`${TRIAL_GUARD_PREFIX}${tenantId}`);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function saveLocalTrialGuard(tenantId, data) {
    if (!tenantId) return;
    try {
      localStorage.setItem(`${TRIAL_GUARD_PREFIX}${tenantId}`, JSON.stringify(data));
    } catch (e) {
      // Ignore storage error
    }
  }

  async function fetchRegistryEntry(key) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return { ok: false, offline: true };
    const cleanId = cleanFirebaseKey(key);
    const url = `${FIREBASE_RTDB_URL}/${REGISTRY_NODE}/${cleanId}.json`;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 9000) : null;
    try {
      const res = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
        signal: controller ? controller.signal : undefined
      });
      if (!res.ok) return { ok: false, status: res.status };
      const data = await res.json();
      return { ok: true, data: data && typeof data === 'object' ? data : null };
    } catch (e) {
      return { ok: false, error: e.message };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function putRegistryEntry(key, payload) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return { ok: false, offline: true };
    const cleanId = cleanFirebaseKey(key);
    const url = `${FIREBASE_RTDB_URL}/${REGISTRY_NODE}/${cleanId}.json`;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined
      });
      return { ok: res.ok, status: res.status };
    } catch (e) {
      return { ok: false, error: e.message };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Active un accès libre de 3 mois (90 jours) avec enregistrement dans Firebase RTDB.
   */
  async function activateFreeTrial(labName, delegateName, phone) {
    const cleanLabDisplay = formatDisplayLab(labName);
    const cleanDelDisplay = formatDisplayDelegate(delegateName);
    const cleanPhone = normalizePhone(phone);

    if (!cleanLabDisplay || !cleanDelDisplay) {
      return { valid: false, reason: 'Veuillez saisir le nom du laboratoire et votre nom et prénom.' };
    }
    if (!isValidPhone(cleanPhone)) {
      return { valid: false, reason: 'Veuillez saisir un numéro de téléphone valide (au moins 6 chiffres).' };
    }

    const identity = await getTenantIdentity(cleanLabDisplay, cleanDelDisplay);
    const trialKey = trialKeyForTenant(identity.tenantId);
    const localGuard = getLocalTrialGuard(identity.tenantId);

    // 1. Vérifier d'abord sur Firebase si une fiche existe déjà (prolongation, modification ou révocation par l'admin)
    const remoteRes = await fetchRegistryEntry(trialKey);
    if (remoteRes.ok && remoteRes.data) {
      const rec = remoteRes.data;
      const status = String(rec.status || 'active').toLowerCase();
      const expiryDate = rec.expiryDate || '';
      const parsedExp = parseExpiryUtc(expiryDate);
      const expiresAt = parsedExp ? parsedExp.toISOString() : '';

      saveLocalTrialGuard(identity.tenantId, {
        key: trialKey,
        status,
        expiryDate,
        expiresAt,
        phone: cleanPhone || rec.phone || '',
        syncedToFirebase: true,
        updatedAt: new Date().toISOString()
      });

      if (status === 'revoked') {
        saveLastIdentity({
          laboratoireNom: cleanLabDisplay,
          delegueNom: cleanDelDisplay,
          telephone: cleanPhone,
          licenseKey: trialKey,
          expiresAt,
          reason: 'revoked'
        });
        return {
          valid: false,
          revoked: true,
          expired: true,
          reason: `Votre clé d’essai (${trialKey}) a été révoquée par l’administrateur. Demandez une nouvelle clé de licence par SMS.`
        };
      }

      if (parsedExp && parsedExp.getTime() <= Date.now()) {
        saveLastIdentity({
          laboratoireNom: cleanLabDisplay,
          delegueNom: cleanDelDisplay,
          telephone: cleanPhone,
          licenseKey: trialKey,
          expiresAt,
          reason: 'expired'
        });
        return {
          valid: false,
          expired: true,
          reason: `Votre période gratuite de 3 mois est dépassée (expirée le ${formatExpiryFr(expiresAt)}). Demandez une nouvelle clé de licence par SMS.`
        };
      }

      const license = {
        laboratoireNom: cleanLabDisplay,
        delegueNom: cleanDelDisplay,
        telephone: cleanPhone,
        licenseKey: trialKey,
        tenantId: identity.tenantId,
        isTrial: true,
        plan: rec.plan || 'GRATUIT',
        duration: String(rec.duration || TRIAL_DURATION_DAYS),
        expiryDate,
        expiresAt,
        status: 'active',
        activatedAt: rec.createdAt || new Date().toISOString(),
        syncedToFirebase: true
      };
      saveLastIdentity(license);
      return { valid: true, license };
    }

    // 2. Fallback garde locale (hors-ligne / serveur indisponible) anti-réinitialisation
    if (localGuard) {
      if (String(localGuard.status || '').toLowerCase() === 'revoked') {
        saveLastIdentity({
          laboratoireNom: cleanLabDisplay,
          delegueNom: cleanDelDisplay,
          telephone: cleanPhone,
          licenseKey: trialKey,
          expiresAt: localGuard.expiresAt,
          reason: 'revoked'
        });
        return {
          valid: false,
          revoked: true,
          expired: true,
          reason: 'Votre clé d’essai a été révoquée. Demandez une nouvelle clé de licence par SMS.'
        };
      }
      const guardExp = parseExpiryUtc(localGuard.expiresAt || localGuard.expiryDate);
      if (guardExp && guardExp.getTime() <= Date.now()) {
        saveLastIdentity({
          laboratoireNom: cleanLabDisplay,
          delegueNom: cleanDelDisplay,
          telephone: cleanPhone,
          licenseKey: trialKey,
          expiresAt: localGuard.expiresAt,
          reason: 'expired'
        });
        return {
          valid: false,
          expired: true,
          reason: `Votre période gratuite de 3 mois est terminée (expirée le ${formatExpiryFr(localGuard.expiresAt)}). Demandez une nouvelle clé de licence par SMS.`
        };
      }
    }

    // 3. Créer la nouvelle clé d'essai de 3 mois (90 jours) et l'enregistrer sur Firebase
    const term = localGuard?.expiryDate && parseExpiryUtc(localGuard.expiryDate)
      ? { expiryDate: localGuard.expiryDate, expiresAt: localGuard.expiresAt }
      : computeTrialExpiry(TRIAL_DURATION_DAYS);

    const nowIso = new Date().toISOString();
    const firebasePayload = {
      id: `trial_lbp_${identity.tenantId}`,
      app: 'LaboPocket Pro',
      key: trialKey,
      doctorName: `${cleanLabDisplay} — ${cleanDelDisplay}`,
      orderNumber: identity.tenantId,
      laboratoireNom: cleanLabDisplay,
      delegueNom: cleanDelDisplay,
      phone: cleanPhone,
      plan: 'GRATUIT',
      maxDevices: 1,
      usedDevices: 1,
      devices: {},
      duration: String(TRIAL_DURATION_DAYS),
      expiryDate: term.expiryDate,
      status: 'active',
      createdAt: nowIso,
      lastUpdated: nowIso,
      notes: 'GRATUIT — Essai 3 mois (90 jours) • LaboPocket Pro',
      revokedAt: null
    };

    const putRes = await putRegistryEntry(trialKey, firebasePayload);

    saveLocalTrialGuard(identity.tenantId, {
      key: trialKey,
      status: 'active',
      expiryDate: term.expiryDate,
      expiresAt: term.expiresAt,
      phone: cleanPhone,
      syncedToFirebase: Boolean(putRes.ok),
      updatedAt: nowIso
    });

    const license = {
      laboratoireNom: cleanLabDisplay,
      delegueNom: cleanDelDisplay,
      telephone: cleanPhone,
      licenseKey: trialKey,
      tenantId: identity.tenantId,
      isTrial: true,
      plan: 'GRATUIT',
      duration: String(TRIAL_DURATION_DAYS),
      expiryDate: term.expiryDate,
      expiresAt: term.expiresAt,
      status: 'active',
      activatedAt: nowIso,
      syncedToFirebase: Boolean(putRes.ok),
      pendingRegistrySync: !putRes.ok,
      pendingPayload: !putRes.ok ? firebasePayload : undefined
    };

    saveLastIdentity(license);
    return { valid: true, license, syncedToFirebase: Boolean(putRes.ok) };
  }

  /**
   * Vérifie une clé de licence complète (LBP-...) ou une clé d'essai (GRATUIT-LBP-...).
   */
  async function verifyLicense(labName, delegateName, providedKey, { checkRemote = false, phone = '' } = {}) {
    const cleanLabDisplay = formatDisplayLab(labName);
    const cleanDelDisplay = formatDisplayDelegate(delegateName);
    const cleanKey = normalizeKeyInput(providedKey);
    const cleanPhone = normalizePhone(phone);

    if (!cleanLabDisplay || !cleanDelDisplay) {
      return { valid: false, reason: 'Veuillez renseigner le nom du laboratoire et votre nom et prénom.' };
    }
    if (!isValidFormat(cleanKey)) {
      return {
        valid: false,
        reason: 'Format de clé invalide. Format attendu : LBP-XXXX-YYYY-ZZZZ-WWWW'
      };
    }

    const identity = await getTenantIdentity(cleanLabDisplay, cleanDelDisplay);

    if (cleanKey.startsWith('GRATUIT-LBP-')) {
      const expectedTrialKey = trialKeyForTenant(identity.tenantId);
      if (cleanKey !== expectedTrialKey) {
        return {
          valid: false,
          reason: 'Cette clé d’essai ne correspond pas à ce laboratoire et ce délégué.'
        };
      }
      if (checkRemote) {
        const res = await activateFreeTrial(cleanLabDisplay, cleanDelDisplay, cleanPhone || getLocalTrialGuard(identity.tenantId)?.phone || '00000000');
        return res;
      }
      const guard = getLocalTrialGuard(identity.tenantId);
      return {
        valid: true,
        license: {
          laboratoireNom: cleanLabDisplay,
          delegueNom: cleanDelDisplay,
          telephone: cleanPhone || guard?.phone || '',
          licenseKey: cleanKey,
          tenantId: identity.tenantId,
          isTrial: true,
          plan: 'GRATUIT',
          expiryDate: guard?.expiryDate || '',
          expiresAt: guard?.expiresAt || '',
          status: guard?.status || 'active',
          activatedAt: new Date().toISOString()
        }
      };
    }

    const expected = await computeLicenseKey(cleanLabDisplay, cleanDelDisplay);
    const expectedLegacy = await computeLegacyKey(cleanLabDisplay, cleanDelDisplay);
    if (cleanKey !== expected && cleanKey !== expectedLegacy) {
      return {
        valid: false,
        reason: 'Clé de licence incorrecte pour ce laboratoire et ce délégué médical.'
      };
    }

    let remoteMeta = {};
    if (checkRemote) {
      const remoteRes = await fetchRegistryEntry(cleanKey);
      if (remoteRes.ok && remoteRes.data) {
        const r = remoteRes.data;
        const st = String(r.status || 'active').toLowerCase();
        const parsedExp = parseExpiryUtc(r.expiryDate);
        if (st === 'revoked') {
          return {
            valid: false,
            revoked: true,
            expired: true,
            reason: 'Cette clé de licence a été révoquée par l’éditeur. Demandez une nouvelle clé par SMS.'
          };
        }
        if (parsedExp && parsedExp.getTime() <= Date.now()) {
          return {
            valid: false,
            expired: true,
            reason: `Cette clé de licence a expiré le ${formatExpiryFr(r.expiryDate)}. Demandez une nouvelle clé par SMS.`
          };
        }
        remoteMeta = {
          plan: r.plan || 'PRO',
          expiryDate: r.expiryDate || '',
          expiresAt: parsedExp ? parsedExp.toISOString() : '',
          status: st
        };
      }
    }

    const license = {
      laboratoireNom: cleanLabDisplay,
      delegueNom: cleanDelDisplay,
      telephone: cleanPhone,
      licenseKey: cleanKey,
      tenantId: identity.tenantId,
      isTrial: false,
      plan: remoteMeta.plan || 'PRO',
      expiryDate: remoteMeta.expiryDate || '',
      expiresAt: remoteMeta.expiresAt || '',
      status: remoteMeta.status || 'active',
      activatedAt: new Date().toISOString()
    };
    saveLastIdentity(license);
    return { valid: true, license };
  }

  /**
   * Vérifie la validité locale + distante (Firebase RTDB : révocation ou modification d'échéance)
   * de la session active.
   */
  async function checkActiveLicenseRemote(license) {
    if (!license) return { ok: false, expired: true, reason: 'Aucune licence active.' };

    // 1. Si l'essai n'avait pas encore pu être poussé sur Firebase (ex. créé hors-ligne), retenter
    if (license.pendingRegistrySync && license.pendingPayload) {
      const existing = await fetchRegistryEntry(license.licenseKey);
      if (existing.ok && !existing.data) {
        const putRes = await putRegistryEntry(license.licenseKey, license.pendingPayload);
        if (putRes.ok) {
          license.pendingRegistrySync = false;
          license.syncedToFirebase = true;
          delete license.pendingPayload;
          await saveLicense(license);
        }
      }
    }

    // 2. Interroger Firebase si connecté
    const remoteRes = await fetchRegistryEntry(license.licenseKey);
    if (remoteRes.ok && remoteRes.data) {
      const r = remoteRes.data;
      const status = String(r.status || 'active').toLowerCase();
      const parsedExp = parseExpiryUtc(r.expiryDate);
      const nextExpiresAt = parsedExp ? parsedExp.toISOString() : '';

      const updated = {
        ...license,
        status,
        expiryDate: r.expiryDate || '',
        expiresAt: nextExpiresAt,
        plan: r.plan || license.plan || (license.isTrial ? 'GRATUIT' : 'PRO'),
        syncedToFirebase: true,
        pendingRegistrySync: false
      };
      delete updated.pendingPayload;

      if (updated.tenantId && updated.isTrial) {
        saveLocalTrialGuard(updated.tenantId, {
          key: updated.licenseKey,
          status,
          expiryDate: updated.expiryDate,
          expiresAt: nextExpiresAt,
          phone: updated.telephone || r.phone || '',
          syncedToFirebase: true,
          updatedAt: new Date().toISOString()
        });
      }

      await saveLicense(updated);
      saveLastIdentity(updated);

      if (status === 'revoked') {
        return {
          ok: false,
          revoked: true,
          expired: true,
          license: updated,
          reason: 'Votre licence a été révoquée par l’administrateur.'
        };
      }
      if (parsedExp && parsedExp.getTime() <= Date.now()) {
        return {
          ok: false,
          expired: true,
          license: updated,
          reason: `Votre période d’utilisation est expirée depuis le ${formatExpiryFr(nextExpiresAt)}.`
        };
      }
      return { ok: true, license: updated };
    }

    // 3. Fallback contrôle d'échéance local
    if (isLicenseExpired(license)) {
      const reason = String(license.status || '').toLowerCase() === 'revoked'
        ? 'Votre licence a été révoquée.'
        : `Votre période gratuite de 3 mois est expirée depuis le ${formatExpiryFr(license.expiresAt || license.expiryDate)}.`;
      saveLastIdentity({ ...license, reason: license.status === 'revoked' ? 'revoked' : 'expired' });
      return { ok: false, expired: true, revoked: license.status === 'revoked', license, reason };
    }

    return { ok: true, license };
  }

  async function getSavedLicense() {
    let parsed = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) parsed = JSON.parse(raw);
    } catch (e) {
      parsed = null;
    }

    if (!parsed && global.LaboDB && global.LaboDB.db) {
      try {
        const meta = await global.LaboDB.getById(global.LABO_STORES.META, 'license_activation');
        if (meta && meta.value) parsed = meta.value;
      } catch (e) {
        // Ignore
      }
    }

    if (!parsed || !parsed.laboratoireNom || !parsed.delegueNom || !parsed.licenseKey) {
      return null;
    }

    const check = await verifyLicense(parsed.laboratoireNom, parsed.delegueNom, parsed.licenseKey, {
      checkRemote: false,
      phone: parsed.telephone || ''
    });
    if (!check.valid) return null;

    return {
      ...check.license,
      ...parsed
    };
  }

  async function saveLicense(licenseRecord) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(licenseRecord));
    if (global.LaboDB && global.LaboDB.db) {
      await global.LaboDB._putLocal(global.LABO_STORES.META, {
        key: 'license_activation',
        value: licenseRecord
      });
    }
  }

  async function clearLicense() {
    localStorage.removeItem(STORAGE_KEY);
    if (global.LaboDB && global.LaboDB.db) {
      await global.LaboDB._deleteLocal(global.LABO_STORES.META, 'license_activation');
    }
  }

  function buildLicenseSmsMessage({ laboratoireNom, delegueNom, telephone, licenseKey, expiresAt, isExpired = false }) {
    const expLabel = expiresAt ? formatExpiryFr(expiresAt) : '—';
    const header = isExpired
      ? 'Bonjour, ma période gratuite LaboPocket Pro est terminée. Je demande une nouvelle clé de licence.'
      : 'Bonjour, je souhaite demander une licence complète LaboPocket Pro.';
    return [
      header,
      `Laboratoire : ${formatDisplayLab(laboratoireNom) || 'NON RENSEIGNÉ'}`,
      `Délégué : ${formatDisplayDelegate(delegueNom) || 'NON RENSEIGNÉ'}`,
      `Téléphone : ${normalizePhone(telephone) || 'NON RENSEIGNÉ'}`,
      `Clé actuelle : ${licenseKey || 'Nouvelle demande'}`,
      `Échéance : ${expLabel}`
    ].join('\n');
  }

  function buildSmsUri(params) {
    const body = buildLicenseSmsMessage(params);
    return `sms:${EDITOR_SMS_PHONE}?body=${encodeURIComponent(body)}`;
  }

  function slugifyLab(labName) {
    const clean = normalizeText(labName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28);
    return clean || 'labo';
  }

  /**
   * Calcule une identité cryptographique cloisonnée pour le couple (Laboratoire, Délégué)
   * et un identifiant unique pour le Laboratoire afin d'empêcher tout mélange de bases locales ou Cloud.
   */
  async function getTenantIdentity(labName, delegateName) {
    const cleanLab = normalizeText(labName);
    const cleanDel = normalizeText(delegateName);
    const labDigest = await sha256Hex(`LAB_SCOPE|${cleanLab}`);
    const tenantDigest = await sha256Hex(`TENANT_SCOPE|${cleanLab}|${cleanDel}`);
    const labHash = labDigest.slice(0, 12).toLowerCase();
    const tenantId = tenantDigest.slice(0, 16).toLowerCase();
    const labSlug = `${slugifyLab(labName)}-${labHash.slice(0, 6)}`;
    return {
      tenantId,
      labHash,
      labSlug,
      normalizedLab: cleanLab,
      normalizedDelegate: cleanDel
    };
  }

  global.LaboLicense = {
    EDITOR_SMS_PHONE,
    TRIAL_DURATION_DAYS,
    computeLicenseKey,
    verifyLicense,
    activateFreeTrial,
    checkActiveLicenseRemote,
    isLicenseExpired,
    getRemainingDays,
    formatExpiryFr,
    isValidFormat,
    normalizeText,
    getTenantIdentity,
    getSavedLicense,
    saveLicense,
    clearLicense,
    saveLastIdentity,
    getLastIdentity,
    buildLicenseSmsMessage,
    buildSmsUri
  };
})(window);
