/**
 * LaboPocket Pro — Service de Licence Cryptographique (Offline-First)
 * Génère et vérifie les clés au format LBP-XXXX-YYYY-ZZZZ-WWWW
 * à partir du Nom du Laboratoire et du Nom complet du Délégué médical.
 */

(function (global) {
  'use strict';

  const LICENSE_SALT = 'LABOPOCKET_PRO_TUNISIE_2026_SECURE_SALT';
  const STORAGE_KEY = 'labopocket_pro_license_v1';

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

    let hash = (sha256PureJs.h = sha256PureJs.h || []);
    let k = (sha256PureJs.k = sha256PureJs.k || []);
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
      const buf = await global.crypto.subtle.digest('SHA-256', utf8Bytes);
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
    }
    // Conversion UTF-8 -> octet-string pour fallback pure JS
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

  function normalizeKeyInput(key) {
    let clean = String(key || '')
      .trim()
      .toUpperCase()
      .replace(/[\u2010-\u2015\u2212]/g, '-')
      .replace(/[\s\u00A0\u200B-\u200D\uFEFF]+/g, '');
    const rawHex = clean.replace(/^LBP-?/, '').replace(/-/g, '');
    if (/^[A-F0-9]{16}$/.test(rawHex)) {
      return `LBP-${rawHex.slice(0, 4)}-${rawHex.slice(4, 8)}-${rawHex.slice(8, 12)}-${rawHex.slice(12, 16)}`;
    }
    return clean;
  }

  function isValidFormat(key) {
    return /^LBP-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/.test(normalizeKeyInput(key));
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

  async function verifyLicense(labName, delegateName, providedKey) {
    const cleanLabDisplay = formatDisplayLab(labName);
    const cleanDelDisplay = formatDisplayDelegate(delegateName);
    const cleanKey = normalizeKeyInput(providedKey);

    if (!cleanLabDisplay || !cleanDelDisplay) {
      return { valid: false, reason: 'Veuillez renseigner le nom du laboratoire et le nom du délégué médical.' };
    }
    if (!isValidFormat(cleanKey)) {
      return {
        valid: false,
        reason: 'Format de clé invalide. Format attendu : LBP-XXXX-YYYY-ZZZZ-WWWW'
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

    return {
      valid: true,
      license: {
        laboratoireNom: cleanLabDisplay,
        delegueNom: cleanDelDisplay,
        licenseKey: cleanKey,
        activatedAt: new Date().toISOString()
      }
    };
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

    const check = await verifyLicense(parsed.laboratoireNom, parsed.delegueNom, parsed.licenseKey);
    if (!check.valid) return null;
    return parsed;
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
    computeLicenseKey,
    verifyLicense,
    isValidFormat,
    normalizeText,
    getTenantIdentity,
    getSavedLicense,
    saveLicense,
    clearLicense
  };
})(window);
