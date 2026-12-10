import { useEffect, useRef, useState } from 'react';
import Modal from './shared/Modal';

// Scan a barcode or QR code with the camera. Uses the browser's own detector where it exists
// (Chrome on Android) and a small library otherwise (iPhone, Firefox), loaded only when needed.
// A USB / Bluetooth scanner works too: it types into the box and presses Enter.

type Detector = { detect: (src: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
declare global {
  interface Window { BarcodeDetector?: new (opts?: { formats?: string[] }) => Detector }
}

export default function BarcodeScanner({ title = 'Scan barcode', onCode, onClose }: {
  title?: string; onCode: (code: string) => void; onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState('Starting camera…');
  const [typed, setTyped] = useState('');
  const done = useRef(false);
  const onCodeRef = useRef(onCode);
  useEffect(() => { onCodeRef.current = onCode; }, [onCode]);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let zxingStop: (() => void) | null = null;
    let cancelled = false;
    const finish = (code: string) => {
      if (done.current || !code) return;
      done.current = true;
      navigator.vibrate?.(80);
      onCodeRef.current(code.trim());
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus('Camera not available here. Type the code or use a scanner.');
        return;
      }
      try {
        if (window.BarcodeDetector) {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
          if (cancelled) return;
          const v = videoRef.current!;
          v.srcObject = stream;
          await v.play().catch(() => {});
          const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'qr_code', 'data_matrix'] });
          setStatus('Point the camera at the barcode');
          timer = setInterval(async () => {
            if (done.current || v.readyState < 2) return;
            try {
              const found = await detector.detect(v);
              if (found[0]?.rawValue) finish(found[0].rawValue);
            } catch { /* keep trying */ }
          }, 250);
        } else {
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          if (cancelled) return;
          const reader = new BrowserMultiFormatReader();
          setStatus('Point the camera at the barcode');
          const controls = await reader.decodeFromConstraints(
            { video: { facingMode: { ideal: 'environment' } }, audio: false },
            videoRef.current!,
            (result) => { if (result) finish(result.getText()); }
          );
          zxingStop = () => controls.stop();
          if (cancelled) zxingStop();
        }
      } catch {
        setStatus('Could not open the camera. Allow camera access (the site must open with https), or type the code.');
      }
    })();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      zxingStop?.();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <Modal title={title} onClose={onClose} maxWidth="max-w-md">
      <div className="space-y-3">
        <div className="relative rounded-xl overflow-hidden bg-black aspect-[4/3]">
          <video ref={videoRef} muted playsInline className="w-full h-full object-cover" />
          <div className="absolute inset-x-8 top-1/2 -translate-y-1/2 h-24 border-2 border-white/80 rounded-lg pointer-events-none" />
        </div>
        <p className="text-xs text-on-surface-variant">{status}</p>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { done.current = true; onCode(typed.trim()); } }}>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus placeholder="Or type / scan with a scanner gun" className="input-field flex-1" />
          <button type="submit" className="btn-primary">Use</button>
        </form>
      </div>
    </Modal>
  );
}
