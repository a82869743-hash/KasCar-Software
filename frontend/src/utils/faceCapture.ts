// Face detection for the staff attendance page. The face-api library and its models
// (~7 MB) are loaded only when a staff member opens the camera, never for the admin app.
type FaceApi = typeof import('@vladmandic/face-api');

let apiPromise: Promise<FaceApi> | null = null;

export function loadFaceApi(): Promise<FaceApi> {
  if (!apiPromise) {
    apiPromise = (async () => {
      const faceapi = await import('@vladmandic/face-api');
      // the bundled TensorFlow build has these at run time; its type file leaves them out
      const tf = faceapi.tf as unknown as { setBackend: (b: string) => Promise<boolean>; ready: () => Promise<void> };
      let ok = false;
      try { ok = await tf.setBackend('webgl'); } catch { ok = false; }
      if (!ok) await tf.setBackend('cpu');
      await tf.ready();
      const url = `${import.meta.env.BASE_URL}models`;
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(url),
        faceapi.nets.faceLandmark68Net.loadFromUri(url),
        faceapi.nets.faceRecognitionNet.loadFromUri(url),
      ]);
      return faceapi;
    })().catch((err) => {
      apiPromise = null;
      throw err;
    });
  }
  return apiPromise;
}

type Pt = { x: number; y: number };
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
/** Eye aspect ratio: drops sharply when the eye closes. */
function ear(eye: Pt[]) {
  return (dist(eye[1], eye[5]) + dist(eye[2], eye[4])) / (2 * dist(eye[0], eye[3]) || 1);
}

export interface FaceFrame {
  faces: number;
  ear: number | null;
  descriptor: number[] | null;
  centred: boolean;
}

/** One detection pass on the live video. */
export async function readFace(faceapi: FaceApi, video: HTMLVideoElement): Promise<FaceFrame> {
  const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
  const all = await faceapi.detectAllFaces(video, opts).withFaceLandmarks().withFaceDescriptors();
  if (all.length !== 1) return { faces: all.length, ear: null, descriptor: null, centred: false };
  const f = all[0];
  const e = (ear(f.landmarks.getLeftEye()) + ear(f.landmarks.getRightEye())) / 2;
  const box = f.detection.box;
  const w = video.videoWidth || 1;
  const centred = box.width / w > 0.22 && box.x > w * 0.05 && box.x + box.width < w * 0.95;
  return { faces: 1, ear: e, descriptor: Array.from(f.descriptor), centred };
}

/**
 * Watches eye openness frame by frame and reports one blink:
 * eyes open, then clearly closed, then open again.
 */
export class BlinkWatcher {
  private open = 0;
  private closed = false;
  blinked = false;

  push(e: number | null) {
    if (e === null) return;
    this.open = Math.max(this.open * 0.97, e); // slowly forgets, follows the open-eye level
    if (this.open < 0.18) return; // no clear open-eye reading yet
    if (!this.closed && e < this.open * 0.72) this.closed = true;
    else if (this.closed && e > this.open * 0.88) this.blinked = true;
  }
}

/** A JPEG snapshot of the video, small enough to upload quickly. */
export function snapshot(video: HTMLVideoElement, maxW = 480): string {
  const scale = Math.min(1, maxW / (video.videoWidth || maxW));
  const c = document.createElement('canvas');
  c.width = Math.round((video.videoWidth || maxW) * scale);
  c.height = Math.round((video.videoHeight || maxW * 0.75) * scale);
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1); // same mirror view the staff member saw
    ctx.drawImage(video, 0, 0, c.width, c.height);
  }
  return c.toDataURL('image/jpeg', 0.72);
}
