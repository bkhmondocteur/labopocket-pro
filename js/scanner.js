/**
 * LaboPocket Pro — Module Scanner Code-Barres & DataMatrix (html5-qrcode)
 * Prend en charge EAN-13, EAN-8, Code-128, QR et DataMatrix pharmaceutique (GS1).
 */

class LaboScanner {
  constructor() {
    this.html5QrCode = null;
    this.isRunning = false;
    this.onDetected = null;
  }

  /**
   * Extrait le GTIN/EAN, le numéro de lot et la date de péremption si le code est un DataMatrix GS1.
   */
  parsePharmaceuticalCode(rawText) {
    const text = String(rawText || '').trim();
    const result = {
      raw: text,
      barcode: text,
      lot: '',
      expiry: ''
    };

    // Format GS1 standard avec séparateurs ou préfixe 01 (GTIN 14 chiffres)
    const cleanGs1 = text.replace(/\u001d/g, '|').replace(/[()]/g, '');
    const gtinMatch = cleanGs1.match(/^01(\d{14})(.*)$/);
    if (gtinMatch) {
      const gtin14 = gtinMatch[1];
      // Si commence par 0, l'EAN-13 correspond aux 13 derniers chiffres
      result.barcode = gtin14.startsWith('0') ? gtin14.slice(1) : gtin14;
      const rest = gtinMatch[2];

      const expMatch = rest.match(/17(\d{6})/);
      if (expMatch) {
        const yy = expMatch[1].slice(0, 2);
        const mm = expMatch[1].slice(2, 4);
        const dd = expMatch[1].slice(4, 6) === '00' ? '28' : expMatch[1].slice(4, 6);
        result.expiry = `20${yy}-${mm}-${dd}`;
      }

      const lotMatch = rest.match(/10([A-Za-z0-9\-_]{2,20})/);
      if (lotMatch) {
        result.lot = lotMatch[1].split('|')[0];
      }
    }

    return result;
  }

  async open(callback) {
    this.onDetected = callback;
    const modal = document.getElementById('modal-scanner');
    const statusEl = document.getElementById('scanner-status-msg');
    const manualInput = document.getElementById('manual-barcode-input');

    manualInput.value = '';
    modal.classList.remove('hidden');
    statusEl.textContent = 'Initialisation de la caméra…';

    if (typeof Html5Qrcode === 'undefined') {
      statusEl.textContent = 'Bibliothèque scanner indisponible hors-ligne. Utilisez la saisie manuelle ci-dessous.';
      return;
    }

    try {
      const formats = typeof Html5QrcodeSupportedFormats !== 'undefined'
        ? [
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.DATA_MATRIX,
            Html5QrcodeSupportedFormats.QR_CODE
          ]
        : undefined;

      this.html5QrCode = new Html5Qrcode('qr-reader', formats ? { formatsToSupport: formats, verbose: false } : false);
      this.isRunning = true;

      await this.html5QrCode.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 160 } },
        (decodedText) => {
          this._handleResult(decodedText);
        },
        () => {
          // Lecture continue : ignorer les frames sans code détecté
        }
      );

      statusEl.textContent = 'Caméra active — placez le code-barres ou DataMatrix dans le cadre.';
    } catch (err) {
      this.isRunning = false;
      statusEl.textContent = 'Caméra inaccessible ou permission refusée. Utilisez la saisie manuelle ci-dessous.';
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
    this.html5QrCode = null;
    modal.classList.add('hidden');
  }
}

window.LaboScanner = new LaboScanner();
