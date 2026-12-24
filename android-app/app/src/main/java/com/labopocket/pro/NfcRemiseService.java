package com.labopocket.pro;

import android.nfc.cardemulation.HostApduService;
import android.os.Bundle;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Service Android HCE (Host Card Emulation) pour transmettre une remise d'échantillons
 * directement de LaboPocket Pro vers DocPocket Medoc par contact NFC sans Internet.
 *
 * Protocole APDU (AID = F04C41424F504B54) :
 *  - SELECT AID  (00 A4 04 00 08 F04C41424F504B54 ...) -> 4 octets longueur big-endian + 90 00
 *  - GET CHUNK   (80 B0 P1 P2 [Le])                     -> jusqu'à 200 octets de données + 90 00
 *  - ACK         (80 AC 00 00 00)                       -> notifie le transfert réussi + 90 00
 */
public class NfcRemiseService extends HostApduService {

    public static final String AID_HEX = "F04C41424F504B54";
    private static final byte[] AID_BYTES = new byte[]{
            (byte) 0xF0, 0x4C, 0x41, 0x42, 0x4F, 0x50, 0x4B, 0x54
    };
    private static final int CHUNK_SIZE = 200;

    private static final byte[] SW_OK = new byte[]{(byte) 0x90, 0x00};
    private static final byte[] SW_NOT_FOUND = new byte[]{0x6A, (byte) 0x82};
    private static final byte[] SW_ERROR = new byte[]{0x6F, 0x00};

    public interface TransferListener {
        void onReaderConnected(int totalBytes);
        void onTransferAcked();
    }

    private static volatile byte[] activePayloadBytes = null;
    private static volatile TransferListener listener = null;

    public static void setActivePayload(String payload, TransferListener transferListener) {
        activePayloadBytes = (payload != null && !payload.isEmpty())
                ? payload.getBytes(StandardCharsets.UTF_8)
                : null;
        listener = transferListener;
    }

    public static void clearActivePayload() {
        activePayloadBytes = null;
        listener = null;
    }

    @Override
    public byte[] processCommandApdu(byte[] commandApdu, Bundle extras) {
        if (commandApdu == null || commandApdu.length < 4) {
            return SW_ERROR;
        }

        // 1. SELECT AID : 00 A4 04 00 <Lc> <AID>
        if (commandApdu[0] == 0x00 && commandApdu[1] == (byte) 0xA4 && commandApdu[2] == 0x04) {
            if (commandApdu.length < 5) return SW_ERROR;
            int lc = commandApdu[4] & 0xFF;
            if (commandApdu.length < 5 + lc) return SW_ERROR;
            byte[] requestedAid = Arrays.copyOfRange(commandApdu, 5, 5 + lc);
            if (!Arrays.equals(AID_BYTES, requestedAid)) {
                return SW_NOT_FOUND;
            }
            byte[] payload = activePayloadBytes;
            if (payload == null || payload.length == 0) {
                return SW_NOT_FOUND;
            }
            TransferListener cb = listener;
            if (cb != null) {
                cb.onReaderConnected(payload.length);
            }
            int len = payload.length;
            return new byte[]{
                    (byte) ((len >> 24) & 0xFF),
                    (byte) ((len >> 16) & 0xFF),
                    (byte) ((len >> 8) & 0xFF),
                    (byte) (len & 0xFF),
                    (byte) 0x90,
                    0x00
            };
        }

        // 2. GET CHUNK : 80 B0 <P1=chunkHi> <P2=chunkLo>
        if (commandApdu[0] == (byte) 0x80 && commandApdu[1] == (byte) 0xB0) {
            byte[] payload = activePayloadBytes;
            if (payload == null || payload.length == 0) {
                return SW_NOT_FOUND;
            }
            int chunkIdx = ((commandApdu[2] & 0xFF) << 8) | (commandApdu[3] & 0xFF);
            int offset = chunkIdx * CHUNK_SIZE;
            if (offset < 0 || offset >= payload.length) {
                return SW_NOT_FOUND;
            }
            int count = Math.min(CHUNK_SIZE, payload.length - offset);
            byte[] out = new byte[count + 2];
            System.arraycopy(payload, offset, out, 0, count);
            out[count] = (byte) 0x90;
            out[count + 1] = 0x00;
            return out;
        }

        // 3. ACK : 80 AC 00 00 ...
        if (commandApdu[0] == (byte) 0x80 && commandApdu[1] == (byte) 0xAC) {
            TransferListener cb = listener;
            if (cb != null) {
                cb.onTransferAcked();
            }
            return SW_OK;
        }

        return SW_ERROR;
    }

    @Override
    public void onDeactivated(int reason) {
        // Lien NFC terminé ou téléphone éloigné
    }
}
