/**
 * البصمة: تسجيل الحضور والانصراف بحساب الشخص نفسه.
 *
 * التحقق الحيوي يتم عبر WebAuthn (مفتاح مرور على الجهاز: بصمة الإصبع أو الوجه أو قفل الجهاز).
 * المتصفح والنظام هما من يختاران طريقة التحقق؛ قد يطلب الجهاز رمز القفل بدل البصمة.
 * على خطة Spark المجانية لا يوجد خادم للتحقق من التوقيع، فالتحقق يتم في المتصفح
 * (معرف المفتاح المسجل لهذا الشخص + علامة «تحقق المستخدم»). وقت البصمة نفسه وقت الخادم دائمًا.
 */
import { addDoc, collection, deleteDoc, doc, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { db } from './firebase';
import { audit, deviceLabel, logged } from './audit';
import { localDay, localToMs, distanceM, type AttRequest, type DayKind, type PunchType } from './attendance';
import type { AttendanceSettings, WorkSchedule } from './types';
import { nowISO } from './format';

type Me = { id: string; name: string };

/* ---------- WebAuthn ---------- */
const b64u = (buf: ArrayBuffer) => {
  const s = String.fromCharCode(...new Uint8Array(buf));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64u = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const challenge = () => crypto.getRandomValues(new Uint8Array(32));

export async function biometricAvailable() {
  try {
    return typeof PublicKeyCredential !== 'undefined' && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch {
    return false;
  }
}

export interface AttDevice {
  id: string;
  uid: string;
  name: string;
  device: string;
  createdAt: string;
}

/** تسجيل بصمة هذا الجهاز لحساب الشخص (مفتاح مرور على الجهاز نفسه) */
async function registerDevice_(me: Me & { username?: string }, label: string) {
  if (!(await biometricAvailable())) throw new Error('هذا الجهاز أو المتصفح لا يدعم البصمة/قفل الجهاز. جرّب متصفح الجهاز الأساسي (Chrome أو Safari) بعد ضبط بصمة أو رمز قفل للجهاز.');
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: challenge(),
      rp: { name: 'أكاديمية الذكاء الاصطناعي الدولية', id: location.hostname },
      user: { id: new TextEncoder().encode(me.id), name: me.username || me.id, displayName: me.name },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60_000,
      attestation: 'none',
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('أُلغي تسجيل البصمة');
  await setDoc(doc(db, 'att_devices', cred.id), { uid: me.id, name: label || deviceLabel(), device: deviceLabel(), createdAt: nowISO() });
  return cred.id;
}

/** التحقق ببصمة أحد أجهزة الشخص المسجلة؛ يعيد معرف المفتاح */
export async function verifyBiometric(credIds: string[]) {
  if (!credIds.length) throw new Error('لم تسجل بصمة على أي جهاز بعد');
  const a = (await navigator.credentials.get({
    publicKey: {
      challenge: challenge(),
      allowCredentials: credIds.map((id) => ({ type: 'public-key' as const, id: fromB64u(id) })),
      userVerification: 'required',
      timeout: 60_000,
      rpId: location.hostname,
    },
  })) as PublicKeyCredential | null;
  if (!a) throw new Error('لم يتم التحقق');
  if (!credIds.includes(a.id)) throw new Error('هذه البصمة ليست مسجلة لحسابك');
  const data = new Uint8Array((a.response as AuthenticatorAssertionResponse).authenticatorData);
  // البايت 32 = الأعلام؛ 0x04 = تم التحقق من المستخدم (بصمة/وجه/رمز القفل)
  if (!(data[32] & 0x04)) throw new Error('الجهاز لم يتحقق من هويتك');
  return a.id;
}
export { b64u };

/* ---------- الموقع ---------- */
export function currentPosition(): Promise<{ lat: number; lng: number; acc: number } | null> {
  return new Promise((res) => {
    if (!('geolocation' in navigator)) return res(null);
    navigator.geolocation.getCurrentPosition(
      (p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy) }),
      () => res(null),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 }
    );
  });
}

/* ---------- البصمة ---------- */
export interface PunchInput {
  type: PunchType;
  method: 'webauthn' | 'device';
  credId?: string | null;
  geo?: { lat: number; lng: number; acc: number } | null;
}

/** بصمة حضور أو انصراف بوقت الخادم */
async function punch_(me: Me, p: PunchInput, settings?: AttendanceSettings) {
  const now = Date.now();
  let geo: Record<string, unknown> | null = null;
  if (p.geo) {
    const f = settings?.geofence;
    const dist = f ? Math.round(distanceM(p.geo, f)) : null;
    geo = { ...p.geo, dist, outside: f ? (dist as number) > f.radius + Math.min(p.geo.acc, 100) : false };
  }
  if (settings?.requireLocation && !p.geo) throw new Error('تعذر تحديد الموقع؛ اسمح للمتصفح باستخدام الموقع ثم أعد المحاولة');
  if (settings?.requireLocation && geo?.outside) throw new Error(`أنت خارج نطاق المقر (${geo.dist} م)؛ البصمة تُقبل داخل المقر فقط`);
  const ref = await addDoc(collection(db, 'att_punches'), {
    uid: me.id,
    name: me.name,
    type: p.type,
    at: serverTimestamp(),
    clientAt: now,
    day: localDay(now),
    method: p.method,
    credId: p.credId || null,
    device: deviceLabel(),
    geo,
  });
  return ref.id;
}

/** بصمة يدوية من الإدارة (نسيان، عطل جهاز) مع السبب */
async function manualPunch_(by: Me, target: { id: string; name: string }, day: string, time: string, type: PunchType, reason: string, requestId?: string) {
  if (!reason.trim()) throw new Error('السبب مطلوب للبصمة اليدوية');
  const ms = localToMs(day, time);
  await addDoc(collection(db, 'att_punches'), {
    uid: target.id,
    name: target.name,
    type,
    at: Timestamp.fromMillis(ms),
    clientAt: ms,
    day,
    method: 'manual',
    by: by.name,
    reason: reason.trim(),
    requestId: requestId || null,
    device: deviceLabel(),
    geo: null,
  });
}

/** إلغاء بصمة خاطئة (لا تُحذف؛ تبقى ظاهرة بأنها ملغاة) */
async function voidPunch_(by: Me, id: string, reason: string) {
  if (!reason.trim()) throw new Error('سبب الإلغاء مطلوب');
  await updateDoc(doc(db, 'att_punches', id), { voided: true, voidReason: reason.trim(), voidBy: by.name });
}

/* ---------- طلبات التصحيح ---------- */
async function requestCorrection_(me: Me, r: { day: string; type: PunchType; time: string; reason: string }) {
  if (!r.reason.trim()) throw new Error('اكتب سبب الطلب');
  await addDoc(collection(db, 'att_requests'), { uid: me.id, name: me.name, day: r.day, type: r.type, time: r.time, reason: r.reason.trim(), status: 'pending', createdAt: nowISO() });
}

async function decideRequest_(by: Me, r: AttRequest, approve: boolean, note = '') {
  if (approve) await manualPunch_(by, { id: r.uid, name: r.name }, r.day, r.time, r.type, `طلب تصحيح: ${r.reason}`, r.id);
  await updateDoc(doc(db, 'att_requests', r.id), { status: approve ? 'approved' : 'rejected', decidedBy: by.name, decidedAt: nowISO(), note });
}

/* ---------- العطل والإجازات ---------- */
async function saveDayMark_(by: Me, m: { day: string; uid?: string | null; kind: DayKind; note?: string; name?: string }) {
  const id = `${m.day}_${m.uid || 'all'}`;
  await setDoc(doc(db, 'att_days', id), { day: m.day, uid: m.uid || null, name: m.name || null, kind: m.kind, note: m.note || '', by: by.name, at: nowISO() });
}
const deleteDayMark_ = (id: string) => deleteDoc(doc(db, 'att_days', id));
const removeDevice_ = (id: string) => deleteDoc(doc(db, 'att_devices', id));

/* ---------- الدوام ---------- */
async function saveSchedule_(uid: string, s: WorkSchedule | null) {
  await updateDoc(doc(db, 'users', uid), { schedule: s ? JSON.parse(JSON.stringify(s)) : null, updatedAt: nowISO() });
}

export const registerDevice = logged('attendance', 'تسجيل بصمة جهاز', registerDevice_);
export const removeDevice = logged('attendance', 'حذف بصمة جهاز', removeDevice_);
export const punch = async (me: Me, p: PunchInput, settings?: AttendanceSettings) => {
  const id = await punch_(me, p, settings);
  void audit('attendance', p.type === 'in' ? 'بصمة حضور' : 'بصمة انصراف', { method: p.method }, id);
  return id;
};
export const manualPunch = logged('attendance', 'بصمة يدوية من الإدارة', manualPunch_);
export const voidPunch = logged('attendance', 'إلغاء بصمة', voidPunch_);
export const requestCorrection = logged('attendance', 'طلب تصحيح بصمة', requestCorrection_);
export const decideRequest = logged('attendance', 'قرار طلب تصحيح بصمة', decideRequest_);
export const saveDayMark = logged('attendance', 'تسجيل عطلة/إجازة', saveDayMark_);
export const deleteDayMark = logged('attendance', 'حذف عطلة/إجازة', deleteDayMark_);
export const saveSchedule = logged('attendance', 'تعديل أوقات الدوام', saveSchedule_);
