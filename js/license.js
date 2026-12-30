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

  function formatDisplayOrder(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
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

  async function computeLicenseKey(labName, delegateName, orderNumber = '') {
    const cleanLab = normalizeText(labName);
    const cleanDelegate = normalizeText(delegateName);
    const cleanOrder = normalizeText(orderNumber);
    const raw = cleanOrder
      ? `${cleanLab}|${cleanDelegate}|${cleanOrder}|${LICENSE_SALT}`
      : `${cleanLab}|${cleanDelegate}|${LICENSE_SALT}`;
    const digest = await sha256Hex(raw);
    return `LBP-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}`;
  }

  async function computeLegacyKey(labName, delegateName) {
    const cleanLab = String(labName || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const cleanDel = String(delegateName || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const digest = await sha256Hex(`${cleanLab}|${cleanDel}|${LICENSE_SALT}`);
    return `LBP-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}`;
  }

  function saveLastIdentity({ laboratoireNom, delegueNom, orderNumber, delegueId, telephone, licenseKey, expiresAt, reason }) {
    try {
      localStorage.setItem(
        LAST_IDENTITY_KEY,
        JSON.stringify({
          laboratoireNom: formatDisplayLab(laboratoireNom),
          delegueNom: formatDisplayDelegate(delegueNom),
          orderNumber: formatDisplayOrder(orderNumber),
          delegueId: delegueId || '',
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

  function clearLocalTrialGuard(tenantId) {
    if (!tenantId) return;
    try {
      localStorage.removeItem(`${TRIAL_GUARD_PREFIX}${tenantId}`);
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
   * Identité hermétique basée sur (Laboratoire, Nom & Prénom, Numéro d'ordre).
   */
  async function activateFreeTrial(labName, delegateName, orderNumber, phone = '') {
    const cleanLabDisplay = formatDisplayLab(labName);
    const cleanDelDisplay = formatDisplayDelegate(delegateName);
    const cleanOrderDisplay = formatDisplayOrder(orderNumber);
    const cleanPhone = normalizePhone(phone);

    if (!cleanLabDisplay || !cleanDelDisplay || !cleanOrderDisplay) {
      return {
        valid: false,
        reason: 'Veuillez saisir le nom du laboratoire, votre nom et prénom ainsi que votre numéro d’ordre.'
      };
    }
    if (cleanPhone && !isValidPhone(cleanPhone)) {
      return { valid: false, reason: 'Numéro de téléphone invalide (au moins 6 chiffres si renseigné).' };
    }

    const identity = await getTenantIdentity(cleanLabDisplay, cleanDelDisplay, cleanOrderDisplay);
    const trialKey = trialKeyForTenant(identity.tenantId);
    const localGuard = getLocalTrialGuard(identity.tenantId);

    // 1. Vérifier d'abord sur Firebase si une fiche existe déjà (renouvellement, modification ou révocation par l'admin)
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
        orderNumber: cleanOrderDisplay,
        delegueId: identity.delegueId,
        phone: cleanPhone || rec.phone || '',
        syncedToFirebase: true,
        updatedAt: new Date().toISOString()
      });

      if (status === 'revoked') {
        saveLastIdentity({
          laboratoireNom: cleanLabDisplay,
          delegueNom: cleanDelDisplay,
          orderNumber: cleanOrderDisplay,
          delegueId: identity.delegueId,
          telephone: cleanPhone || rec.phone || '',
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
          orderNumber: cleanOrderDisplay,
          delegueId: identity.delegueId,
          telephone: cleanPhone || rec.phone || '',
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
        orderNumber: cleanOrderDisplay,
        delegueId: identity.delegueId,
        telephone: cleanPhone || rec.phone || '',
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
          orderNumber: cleanOrderDisplay,
          delegueId: identity.delegueId,
          telephone: cleanPhone || localGuard.phone || '',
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
          orderNumber: cleanOrderDisplay,
          delegueId: identity.delegueId,
          telephone: cleanPhone || localGuard.phone || '',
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

    // 3. Créer la nouvelle clé d'essai de 3 mois (90 jours) et enregistrer l'ID délégué sur Firebase
    const term = localGuard?.expiryDate && parseExpiryUtc(localGuard.expiryDate)
      ? { expiryDate: localGuard.expiryDate, expiresAt: localGuard.expiresAt }
      : computeTrialExpiry(TRIAL_DURATION_DAYS);

    const nowIso = new Date().toISOString();
    const firebasePayload = {
      id: `trial_lbp_${identity.tenantId}`,
      delegueId: identity.delegueId,
      tenantId: identity.tenantId,
      app: 'LaboPocket Pro',
      key: trialKey,
      doctorName: `${cleanLabDisplay} — ${cleanDelDisplay} (N° ${cleanOrderDisplay})`,
      orderNumber: cleanOrderDisplay,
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
      notes: `GRATUIT — Essai 3 mois (90 jours) • ID ${identity.delegueId} • N° Ordre ${cleanOrderDisplay}`,
      revokedAt: null
    };

    const putRes = await putRegistryEntry(trialKey, firebasePayload);

    saveLocalTrialGuard(identity.tenantId, {
      key: trialKey,
      status: 'active',
      expiryDate: term.expiryDate,
      expiresAt: term.expiresAt,
      orderNumber: cleanOrderDisplay,
      delegueId: identity.delegueId,
      phone: cleanPhone,
      syncedToFirebase: Boolean(putRes.ok),
      updatedAt: nowIso
    });

    const license = {
      laboratoireNom: cleanLabDisplay,
      delegueNom: cleanDelDisplay,
      orderNumber: cleanOrderDisplay,
      delegueId: identity.delegueId,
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
  async function verifyLicense(labName, delegateName, providedKey, { checkRemote = false, phone = '', orderNumber = '' } = {}) {
    const cleanLabDisplay = formatDisplayLab(labName);
    const cleanDelDisplay = formatDisplayDelegate(delegateName);
    const cleanOrderDisplay = formatDisplayOrder(orderNumber);
    const cleanKey = normalizeKeyInput(providedKey);
    const cleanPhone = normalizePhone(phone);

    if (!cleanLabDisplay || !cleanDelDisplay || !cleanOrderDisplay) {
      return {
        valid: false,
        reason: 'Veuillez renseigner le nom du laboratoire, votre nom et prénom ainsi que votre numéro d’ordre.'
      };
    }
    if (!isValidFormat(cleanKey)) {
      return {
        valid: false,
        reason: 'Format de clé invalide. Format attendu : LBP-XXXX-YYYY-ZZZZ-WWWW'
      };
    }

    const identity = await getTenantIdentity(cleanLabDisplay, cleanDelDisplay, cleanOrderDisplay);

    if (cleanKey.startsWith('GRATUIT-LBP-')) {
      const expectedTrialKey = trialKeyForTenant(identity.tenantId);
      if (cleanKey !== expectedTrialKey) {
        return {
          valid: false,
          reason: 'Cette clé d’essai ne correspond pas à ce laboratoire, ce délégué et ce numéro d’ordre.'
        };
      }
      if (checkRemote) {
        return activateFreeTrial(cleanLabDisplay, cleanDelDisplay, cleanOrderDisplay, cleanPhone || getLocalTrialGuard(identity.tenantId)?.phone || '');
      }
      const guard = getLocalTrialGuard(identity.tenantId);
      return {
        valid: true,
        license: {
          laboratoireNom: cleanLabDisplay,
          delegueNom: cleanDelDisplay,
          orderNumber: cleanOrderDisplay,
          delegueId: identity.delegueId,
          telephone: cleanPhone || guard?.phone || '',
          licenseKey: cleanKey,
          tenantId: identity.tenantId,
          isTrial: true,
          plan: 'GRATUIT',
          expiryDate: guard?.expiryDate || '',
          expiresAt: guard?.expiresAt || '',
          status: guard?.status || 'active',
          syncedToFirebase: Boolean(guard?.syncedToFirebase),
          activatedAt: new Date().toISOString()
        }
      };
    }

    const expectedWithOrder = await computeLicenseKey(cleanLabDisplay, cleanDelDisplay, cleanOrderDisplay);
    const expectedWithoutOrder = await computeLicenseKey(cleanLabDisplay, cleanDelDisplay, '');
    const expectedLegacy = await computeLegacyKey(cleanLabDisplay, cleanDelDisplay);
    if (cleanKey !== expectedWithOrder && cleanKey !== expectedWithoutOrder && cleanKey !== expectedLegacy) {
      return {
        valid: false,
        reason: 'Clé de licence incorrecte pour ce laboratoire, ce délégué médical et ce numéro d’ordre.'
      };
    }

    let remoteMeta = {};
    let syncedFlag = false;
    if (checkRemote) {
      const remoteRes = await fetchRegistryEntry(cleanKey);
      if (remoteRes.ok && remoteRes.data) {
        syncedFlag = true;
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
      orderNumber: cleanOrderDisplay,
      delegueId: identity.delegueId,
      telephone: cleanPhone,
      licenseKey: cleanKey,
      tenantId: identity.tenantId,
      isTrial: false,
      plan: remoteMeta.plan || 'PRO',
      expiryDate: remoteMeta.expiryDate || '',
      expiresAt: remoteMeta.expiresAt || '',
      status: remoteMeta.status || 'active',
      syncedToFirebase: syncedFlag,
      activatedAt: new Date().toISOString()
    };
    saveLastIdentity(license);
    return { valid: true, license };
  }

  /**
   * Vérifie la validité locale + distante (Firebase RTDB : révocation, suppression ou modification d'échéance)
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
    if (remoteRes.ok && remoteRes.data === null && license.syncedToFirebase) {
      // Fiche supprimée explicitement par l'administrateur dans Firebase RTDB
      if (license.tenantId && license.isTrial) {
        clearLocalTrialGuard(license.tenantId);
      }
      const deletedState = { ...license, reason: 'deleted' };
      saveLastIdentity(deletedState);
      return {
        ok: false,
        revoked: true,
        deleted: true,
        expired: false,
        license: deletedState,
        reason: 'Votre fiche d’essai / licence a été effacée sur Firebase par l’administrateur.'
      };
    }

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
          orderNumber: updated.orderNumber || r.orderNumber || '',
          delegueId: updated.delegueId || r.delegueId || '',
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

    const orderNum = parsed.orderNumber || 'DLG-001';
    const check = await verifyLicense(parsed.laboratoireNom, parsed.delegueNom, parsed.licenseKey, {
      checkRemote: false,
      phone: parsed.telephone || '',
      orderNumber: orderNum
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

  function buildLicenseSmsMessage({ laboratoireNom, delegueNom, orderNumber, delegueId, telephone, licenseKey, expiresAt, isExpired = false }) {
    const expLabel = expiresAt ? formatExpiryFr(expiresAt) : '—';
    const header = isExpired
      ? 'Bonjour, ma période gratuite LaboPocket Pro est terminée. Je demande une nouvelle clé de licence.'
      : 'Bonjour, je souhaite demander une licence complète LaboPocket Pro.';
    const lines = [
      header,
      `Laboratoire : ${formatDisplayLab(laboratoireNom) || 'NON RENSEIGNÉ'}`,
      `Délégué : ${formatDisplayDelegate(delegueNom) || 'NON RENSEIGNÉ'}`,
      `N° d'ordre : ${formatDisplayOrder(orderNumber) || 'NON RENSEIGNÉ'}`
    ];
    if (delegueId) lines.push(`ID Délégué : ${delegueId}`);
    if (normalizePhone(telephone)) lines.push(`Téléphone : ${normalizePhone(telephone)}`);
    lines.push(`Clé actuelle : ${licenseKey || 'Nouvelle demande'}`);
    lines.push(`Échéance : ${expLabel}`);
    return lines.join('\n');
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
   * Calcule une identité cryptographique cloisonnée pour le triplet (Laboratoire, Délégué, Numéro d'ordre)
   * et un identifiant unique pour le Laboratoire afin d'empêcher tout mélange de bases locales ou Cloud.
   */
  async function getTenantIdentity(labName, delegateName, orderNumber = '') {
    const cleanLab = normalizeText(labName);
    const cleanDel = normalizeText(delegateName);
    const cleanOrder = normalizeText(orderNumber);
    const labDigest = await sha256Hex(`LAB_SCOPE|${cleanLab}`);
    const tenantRaw = cleanOrder
      ? `TENANT_SCOPE|${cleanLab}|${cleanDel}|${cleanOrder}`
      : `TENANT_SCOPE|${cleanLab}|${cleanDel}`;
    const tenantDigest = await sha256Hex(tenantRaw);
    const legacyDigest = await sha256Hex(`TENANT_SCOPE|${cleanLab}|${cleanDel}`);
    const labHash = labDigest.slice(0, 12).toLowerCase();
    const tenantId = tenantDigest.slice(0, 16).toLowerCase();
    const legacyTenantId = legacyDigest.slice(0, 16).toLowerCase();
    const delegueId = `DLG-${tenantId.toUpperCase()}`;
    const labSlug = `${slugifyLab(labName)}-${labHash.slice(0, 6)}`;
    return {
      tenantId,
      legacyTenantId,
      delegueId,
      labHash,
      labSlug,
      normalizedLab: cleanLab,
      normalizedDelegate: cleanDel,
      normalizedOrder: cleanOrder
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
    formatDisplayOrder,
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
