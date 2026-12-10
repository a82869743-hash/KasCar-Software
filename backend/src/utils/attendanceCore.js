// Attendance rules as plain functions (no database), so they can be unit-tested.

/** Metres between two GPS points (haversine). */
function distanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const rad = (d) => (Number(d) * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Euclidean distance between two 128-number face descriptors (lower = more alike). */
function faceDistance(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return Infinity;
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Number(a[i]) - Number(b[i]);
    s += d * d;
  }
  return Math.sqrt(s);
}

/** A descriptor sent by a phone must be 128 finite numbers in a sane range. */
function validDescriptor(d) {
  return Array.isArray(d) && d.length === 128 && d.every((x) => Number.isFinite(Number(x)) && Math.abs(Number(x)) < 2);
}

/**
 * Check a punch against the garage location and the enrolled faces.
 * Returns { ok, reason, distance, faceDistance }.
 * reason: no_location_set | no_gps | gps_weak | too_far | no_face_enrolled | face_missing | no_blink | face_mismatch
 */
function checkPunch({ lat, lng, accuracy, descriptor, blink }, { garageLat, garageLng, radius, maxAccuracy, requireFace, threshold, faces }) {
  const out = { ok: false, reason: null, distance: null, faceDistance: null };
  if (!Number.isFinite(Number(garageLat)) || !Number.isFinite(Number(garageLng)) || garageLat === '' || garageLng === '') {
    out.reason = 'no_location_set';
    return out;
  }
  const missing = (v) => v === null || v === undefined || v === '' || !Number.isFinite(Number(v));
  if (missing(lat) || missing(lng)) {
    out.reason = 'no_gps';
    return out;
  }
  out.distance = Math.round(distanceMeters(Number(lat), Number(lng), Number(garageLat), Number(garageLng)));
  const acc = Number(accuracy);
  if (!Number.isFinite(acc) || acc > maxAccuracy) {
    out.reason = 'gps_weak';
    return out;
  }
  if (out.distance > radius) {
    out.reason = 'too_far';
    return out;
  }
  if (requireFace) {
    if (!faces || !faces.length) {
      out.reason = 'no_face_enrolled';
      return out;
    }
    if (!validDescriptor(descriptor)) {
      out.reason = 'face_missing';
      return out;
    }
    if (!blink) {
      out.reason = 'no_blink';
      return out;
    }
    out.faceDistance = Math.min(...faces.map((f) => faceDistance(descriptor, f)));
    out.faceDistance = Math.round(out.faceDistance * 1000) / 1000;
    if (out.faceDistance > threshold) {
      out.reason = 'face_mismatch';
      return out;
    }
  }
  out.ok = true;
  return out;
}

const toMin = (hhmm) => {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
/** Minutes after midnight of a 'YYYY-MM-DD HH:MM:SS' local time. */
const minutesOf = (dt) => toMin(String(dt).slice(11, 16));

/** Late minutes at check-in (0 inside the grace period). */
function lateMinutes(checkInAt, shiftStart, grace) {
  const late = minutesOf(checkInAt) - toMin(shiftStart);
  return late > Number(grace || 0) ? late : 0;
}

/** Early-leave and overtime minutes at check-out, and whether it is a half day. */
function checkoutStats(checkInAt, checkOutAt, shiftStart, shiftEnd, { otAfter = 30, halfBelowPct = 50 } = {}) {
  const end = toMin(shiftEnd);
  const out = minutesOf(checkOutAt);
  const early = Math.max(0, end - out);
  const over = out - end;
  const overtime = over >= Number(otAfter || 0) && over > 0 ? over : 0;
  const shiftLen = Math.max(1, end - toMin(shiftStart));
  const worked = Math.max(0, out - minutesOf(checkInAt));
  const half = Number(halfBelowPct) > 0 && worked < (shiftLen * Number(halfBelowPct)) / 100;
  return { early, overtime, worked, half };
}

const REASON_TEXT = {
  no_location_set: 'The garage location is not set yet. Ask the admin to set it on the Attendance page.',
  no_gps: 'Location is off. Turn on location for this site and try again.',
  gps_weak: 'GPS is not accurate enough yet. Step near a door or window, wait a few seconds and try again.',
  too_far: 'You are not at the garage.',
  no_face_enrolled: 'Your face is not registered or not approved yet.',
  face_missing: 'No face was seen. Look straight at the camera in good light.',
  no_blink: 'Please blink once while the camera is on.',
  face_mismatch: 'Face does not match the registered staff member.',
};

module.exports = { distanceMeters, faceDistance, validDescriptor, checkPunch, toMin, minutesOf, lateMinutes, checkoutStats, REASON_TEXT };
