import type { Role } from './types';

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'الإدارة',
  deputy: 'نائب المدير',
  accountant: 'المحاسب',
  registrar: 'مسؤول التسجيل',
  secretary: 'السكرتير',
  trainer: 'المدرب',
  ai_agent: 'مساعد ذكي (وكيل)',
};

export const ROLES: Role[] = ['admin', 'deputy', 'accountant', 'registrar', 'secretary', 'trainer', 'ai_agent'];

/** الاسم الذي يُسجل في كل عملية ينفذها حساب الوكيل الذكي */
export const AI_BY = 'ذكاء اصطناعي';

const is = (r: Role | undefined, list: Role[]) => !!r && list.includes(r);

/**
 * صلاحيات الواجهة. يجب أن تبقى مطابقة لقواعد firestore.rules
 * (الحماية الفعلية في القواعد، وهذه لإظهار/إخفاء الأزرار فقط).
 */
export const can = {
  manageUsers: (r?: Role) => is(r, ['admin']),
  settings: (r?: Role) => is(r, ['admin', 'deputy']),
  deleteRecords: (r?: Role) => is(r, ['admin', 'deputy']),
  editCourses: (r?: Role) => is(r, ['admin', 'deputy', 'registrar']),
  removeEnrollment: (r?: Role) => is(r, ['admin', 'deputy', 'registrar']),
  editProducts: (r?: Role) => is(r, ['admin', 'deputy', 'registrar']),
  /** إضافة وتعديل الطلاب والتسجيل في الدورات والبيع */
  staff: (r?: Role) => is(r, ['admin', 'deputy', 'registrar', 'secretary']),
  /** قراءة الطلاب والدورات والمنتجات (المحاسب والوكيل للمطابقة: قراءة فقط) */
  viewData: (r?: Role) => is(r, ['admin', 'deputy', 'registrar', 'secretary', 'accountant', 'ai_agent']),
  /** رؤية رسوم الطلاب وتسجيل الدفعات */
  fees: (r?: Role) => is(r, ['admin', 'deputy', 'registrar', 'secretary', 'accountant']),
  /** قسم المالية (القراءة) */
  accounting: (r?: Role) => is(r, ['admin', 'deputy', 'accountant', 'ai_agent']),
  /** إنشاء وتعديل واعتماد القيود (الوكيل الذكي ينشئ مسودات فقط) */
  postEntries: (r?: Role) => is(r, ['admin', 'deputy', 'accountant']),
  /** إقفال الأشهر (فتحها للإدارة ونائب المدير فقط) */
  lockMonths: (r?: Role) => is(r, ['admin', 'deputy', 'accountant']),
  unlockMonths: (r?: Role) => is(r, ['admin', 'deputy']),
  /** تنزيل النسخة الاحتياطية الكاملة */
  backup: (r?: Role) => is(r, ['admin', 'deputy', 'accountant']),
  /** ترحيل الأرشيف والمطابقة */
  migrate: (r?: Role) => is(r, ['admin']),
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  admin: 'كل الصلاحيات، وإدارة المستخدمين والإعدادات، وترحيل الأرشيف',
  deputy: 'كل البيانات والمالية والإعدادات والحذف، دون إدارة المستخدمين',
  accountant: 'قسم المالية كاملا دون حذف، وتسجيل دفعات الطلاب، وقراءة الطلاب والدورات والمبيعات للمطابقة',
  registrar: 'الطلاب، إنشاء وتعديل الدورات، التسجيل والمدفوعات، الحضور، المنتجات (بدون المالية)',
  secretary: 'الطلاب، التسجيل في الدورات والمدفوعات، الحضور، البيع (بدون المالية)',
  trainer: 'دوراته فقط: قائمة الطلاب وتحضير الحضور والغياب',
  ai_agent: 'حساب لوكيل ذكي يعمل من حاسوبك: يقرأ المالية ويُدخل قيودا كمسودات فقط باسم "ذكاء اصطناعي" بانتظار اعتماد المحاسب. بدون حذف أو إعدادات',
};
