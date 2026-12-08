/**
 * LaboPocket Pro — Module Scanner Code-Barres / QR & DataMatrix GS1
 * Aligné sur la procédure médicale DocPocket Medocs :
 *  - Analyse GS1 DataMatrix / QR (AI 01 GTIN, 17 Date Exp, 10 Lot, 21 Série) & EAN-13 / EAN-8 / Code-128
 *  - Scanner caméra mobile/desktop (html5-qrcode) avec Torche/Flash & changement de caméra
 *  - Écouteur global pour douchette USB (émulation clavier rapide < 80 ms + Entrée)
 */

class LaboScanner {
  constructor() {
    this.html5QrCode = null;
    this.isRunning = false;
    this.onDetected = null;
    this.torchEnabled = false;
    this.cameras = [];
    this.currentCameraIndex = 0;

    // État écouteur douchette USB
    this.hardwareListeners = [];
    this.hwBuffer = '';
    this.hwLastTime = 0;
    this.hwListening = false;
    this._onKeyDownBound = this._handleHardwareKeyDown.bind(this);
  }

  // ==================== PARSEUR GS1 / EAN-13 / QR MÉDICAL ====================

  _daysInMonth(month, year) {
    return new Date(year, month, 0).getDate();
  }

  _parseGs1Date(yymmdd) {
    if (!/^\d{6}$/.test(yymmdd)) return null;
    const yy = parseInt(yymmdd.slice(0, 2), 10);
    const mm = parseInt(yymmdd.slice(2, 4), 10);
    const ddRaw = parseInt(yymmdd.slice(4, 6), 10);
    if (mm < 1 || mm > 12) return null;

    const year = 2000 + yy;
    const maxDay = this._daysInMonth(mm, year);
    const day = ddRaw === 0 ? maxDay : Math.min(ddRaw, maxDay);

    const iso = `${year}-${String(mm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const fr = `${String(day).padStart(2, '0')}/${String(mm).padStart(2, '0')}/${year}`;
    return { iso, fr };
  }

  _normalizeGtin(raw) {
    const clean = String(raw || '').trim();
    if (clean.length === 14 && clean.startsWith('0')) {
      return clean.slice(1);
    }
    return clean;
  }

  /**
   * Analyse complète d'un code scanné (EAN-13, EAN-8, QR Code, Code-128 ou DataMatrix GS1).
   */
  parsePharmaceuticalCode(rawText) {
    const cleaned = String(rawText || '').trim();
    const emptyRes = {
      type: 'unknown',
      raw: cleaned,
      barcode: cleaned,
      lot: '',
      expiry: '',
      expiryFormatted: '',
      serial: '',
      requiresManualExpiry: true
    };

    if (!cleaned) return emptyRes;

    // 1. EAN-13 / CIP-13 (13 chiffres) ou EAN-8 (8 chiffres)
    if (/^\d{13}$/.test(cleaned) || /^\d{8}$/.test(cleaned)) {
      return {
        ...emptyRes,
        type: 'ean13',
        barcode: cleaned
      };
    }

    // 2. GS1 entre parenthèses : (01)03400930001122(17)260531(10)LOT123(21)SN456
    if (cleaned.includes('(') && cleaned.includes(')')) {
      let gtin = '';
      let lot = '';
      let expiry = '';
      let expiryFormatted = '';
      let serial = '';

      const regex = /\((01|17|10|21)\)([^()]+)/g;
      let match;
      while ((match = regex.exec(cleaned)) !== null) {
        const ai = match[1];
        const val = match[2].trim();
        if (ai === '01') gtin = this._normalizeGtin(val);
        else if (ai === '17') {
          const d = this._parseGs1Date(val);
          if (d) {
            expiry = d.iso;
            expiryFormatted = d.fr;
          }
        } else if (ai === '10') lot = val;
        else if (ai === '21') serial = val;
      }

      const hasGs1 = Boolean(gtin || lot || expiry);
      return {
        type: hasGs1 ? 'gs1DataMatrix' : 'qr_or_code128',
        raw: cleaned,
        barcode: gtin || cleaned,
        lot,
        expiry,
        expiryFormatted,
        serial,
        requiresManualExpiry: !expiry
      };
    }

    // 3. GS1 continu brut avec FNC1 / ASCII 29 (\x1D, <GS>, ~29)
    const gs = '\u001d';
    const stream = cleaned.replace(/<GS>|~29/g, gs);
    let gtin = '';
    let lot = '';
    let expiry = '';
    let expiryFormatted = '';
    let serial = '';

    let idx = 0;
    while (idx < stream.length) {
      while (idx < stream.length && stream[idx] === gs) idx++;
      if (idx >= stream.length) break;

      if (idx + 2 <= stream.length) {
        const ai = stream.slice(idx, idx + 2);
        if (ai === '01' && idx + 16 <= stream.length) {
          gtin = this._normalizeGtin(stream.slice(idx + 2, idx + 16));
          idx += 16;
          continue;
        }
        if (ai === '17' && idx + 8 <= stream.length) {
          const d = this._parseGs1Date(stream.slice(idx + 2, idx + 8));
          if (d) {
            expiry = d.iso;
            expiryFormatted = d.fr;
          }
          idx += 8;
          continue;
        }
        if (ai === '10') {
          idx += 2;
          const end = stream.indexOf(gs, idx);
          if (end !== -1) {
            lot = stream.slice(idx, end);
            idx = end + 1;
          } else {
            lot = stream.slice(idx);
            idx = stream.length;
          }
          continue;
        }
        if (ai === '21') {
          idx += 2;
          const end = stream.indexOf(gs, idx);
          if (end !== -1) {
            serial = stream.slice(idx, end);
            idx = end + 1;
          } else {
            serial = stream.slice(idx);
            idx = stream.length;
          }
          continue;
        }
      }
      idx++;
    }

    const hasRawGs1 = Boolean(gtin || lot || expiry);
    return {
      type: hasRawGs1 ? 'gs1DataMatrix' : 'qr_or_code128',
      raw: cleaned,
      barcode: gtin || cleaned,
      lot,
      expiry,
      expiryFormatted,
      serial,
      requiresManualExpiry: !expiry
    };
  }

  // ==================== ÉCOUTEUR DOUCHETTE USB GLOBALE ====================

  startHardwareListening() {
    if (this.hwListening) return;
    document.addEventListener('keydown', this._onKeyDownBound, true);
    this.hwListening = true;
  }

  stopHardwareListening() {
    if (!this.hwListening) return;
    document.removeEventListener('keydown', this._onKeyDownBound, true);
    this.hwListening = false;
  }

  onHardwareScan(callback) {
    if (!this.hardwareListeners.includes(callback)) {
      this.hardwareListeners.push(callback);
    }
  }

  _handleHardwareKeyDown(event) {
    // Si l'utilisateur saisit dans un textarea ou champ de recherche texte normal lentement, on ignore au-delà de 80 ms
    const now = performance.now();
    const elapsed = now - this.hwLastTime;
    this.hwLastTime = now;

    if (elapsed > 80 && this.hwBuffer.length > 0) {
      this.hwBuffer = '';
    }

    if (event.key === 'Enter') {
      if (this.hwBuffer.length >= 8) {
        const scanned = this.hwBuffer.trim();
        this.hwBuffer = '';
        // Éviter qu'un Enter de douchette ne soumette involontairement un formulaire hors cible
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== 'TEXTAREA') {
          event.preventDefault();
          event.stopPropagation();
        }
        const parsed = this.parsePharmaceuticalCode(scanned);
        this.hardwareListeners.forEach((cb) => {
          try {
            cb(parsed);
          } catch (e) {
            // Ignorer erreur listener
          }
        });
      } else {
        this.hwBuffer = '';
      }
      return;
    }

    if (event.key && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.hwBuffer += event.key;
    }
  }

  // ==================== SCANNER CAMÉRA (HTML5-QRCODE) ====================

  async open(callback, title = 'Scanner Code-barres / QR / DataMatrix') {
    this.onDetected = callback;
    this.torchEnabled = false;
    const modal = document.getElementById('modal-scanner');
    const titleEl = document.getElementById('modal-scanner-title');
    const statusEl = document.getElementById('scanner-status-msg');
    const manualInput = document.getElementById('manual-barcode-input');
    const torchBtn = document.getElementById('btn-scanner-torch');

    if (titleEl) titleEl.textContent = title;
    if (torchBtn) torchBtn.classList.remove('active');
    manualInput.value = '';
    modal.classList.remove('hidden');
    statusEl.textContent = 'Initialisation de la caméra…';

    if (typeof Html5Qrcode === 'undefined') {
      statusEl.textContent = 'Bibliothèque scanner indisponible hors-ligne. Utilisez la saisie manuelle ou une douchette USB.';
      return;
    }

    try {
      const formats = typeof Html5QrcodeSupportedFormats !== 'undefined'
        ? [
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.UPC_E,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.DATA_MATRIX,
            Html5QrcodeSupportedFormats.QR_CODE
          ]
        : undefined;

      this.html5QrCode = new Html5Qrcode('qr-reader', formats ? { formatsToSupport: formats, verbose: false } : false);

      try {
        this.cameras = await Html5Qrcode.getCameras();
      } catch (e) {
        this.cameras = [];
      }

      const backIdx = this.cameras.findIndex((c) => /back|rear|environment|arrière/i.test(c.label));
      this.currentCameraIndex = backIdx >= 0 ? backIdx : 0;

      const cameraConfig = this.cameras.length > 0
        ? this.cameras[this.currentCameraIndex].id
        : { facingMode: 'environment' };

      await this._startWithCamera(cameraConfig);
      statusEl.textContent = 'Caméra active — pointez vers le code-barres EAN-13, QR ou DataMatrix GS1.';
    } catch (err) {
      this.isRunning = false;
      statusEl.textContent = 'Caméra inaccessible ou permission refusée. Utilisez la saisie manuelle ou une douchette USB.';
    }
  }

  async _startWithCamera(cameraIdOrConstraints) {
    this.isRunning = true;
    await this.html5QrCode.start(
      cameraIdOrConstraints,
      { fps: 12, qrbox: { width: 250, height: 170 } },
      (decodedText) => {
        this._handleResult(decodedText);
      },
      () => {}
    );
  }

  async toggleTorch() {
    if (!this.html5QrCode || !this.isRunning) return false;
    try {
      this.torchEnabled = !this.torchEnabled;
      await this.html5QrCode.applyVideoConstraints({
        advanced: [{ torch: this.torchEnabled }]
      });
      const torchBtn = document.getElementById('btn-scanner-torch');
      if (torchBtn) torchBtn.classList.toggle('active', this.torchEnabled);
      return true;
    } catch (e) {
      this.torchEnabled = false;
      return false;
    }
  }

  async switchCamera() {
    if (!this.html5QrCode || this.cameras.length < 2) return false;
    try {
      if (this.isRunning) {
        await this.html5QrCode.stop();
        this.isRunning = false;
      }
      this.currentCameraIndex = (this.currentCameraIndex + 1) % this.cameras.length;
      await this._startWithCamera(this.cameras[this.currentCameraIndex].id);
      return true;
    } catch (e) {
      return false;
    }
  }

  _handleResult(rawCode) {
    const parsed = this.parsePharmaceuticalCode(rawCode);
    const cb = this.onDetected;
    this.close().then(() => {
      if (typeof cb === 'function') {
        cb(parsed);
      }
    });
  }

  submitManual(code) {
    const clean = String(code || '').trim();
    if (!clean) return;
    this._handleResult(clean);
  }

  async close() {
    const modal = document.getElementById('modal-scanner');
    if (this.html5QrCode && this.isRunning) {
      try {
        await this.html5QrCode.stop();
        await this.html5QrCode.clear();
      } catch (e) {
        // Ignorer si déjà arrêté
      }
    }
    this.isRunning = false;
    this.torchEnabled = false;
    this.html5QrCode = null;
    modal.classList.add('hidden');
  }
}

window.LaboScanner = new LaboScanner();
