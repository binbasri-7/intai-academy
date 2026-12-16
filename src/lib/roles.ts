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
  // السكرتير له كل صلاحيات مسؤول التسجيل (يمكن أن يكون شخصا واحدا أو شخصين)
  editCourses: (r?: Role) => is(r, ['admin', 'deputy', 'registrar', 'secretary']),
  removeEnrollment: (r?: Role) => is(r, ['admin', 'deputy', 'registrar', 'secretary']),
  editProducts: (r?: Role) => is(r, ['admin', 'deputy', 'registrar', 'secretary']),
  /** إنشاء المهام ومراجعتها */
  manageTasks: (r?: Role) => is(r, ['admin', 'deputy']),
  /** الديون: رؤية قائمة المطلوب تحصيله */
  viewDebts: (r?: Role) => is(r, ['admin', 'deputy', 'accountant', 'registrar', 'secretary', 'ai_agent']),
  /** تسجيل دين/طلب مبلغ */
  addDebts: (r?: Role) => is(r, ['admin', 'deputy', 'accountant']),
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
  /** ترحيل الأرشيف والمطابقة وتوحيد العملاء */
  migrate: (r?: Role) => is(r, ['admin']),
  /** حاضنة الأعمال: التشغيل اليومي (السكرتير ومسؤول التسجيل والإدارة) */
  incubator: (r?: Role) => is(r, ['admin', 'deputy', 'secretary', 'registrar']),
  /** قراءة الحاضنة (المحاسب للمراجعة والترحيل) */
  incubatorRead: (r?: Role) => is(r, ['admin', 'deputy', 'secretary', 'registrar', 'accountant']),
  /** الأسعار والساعات والخطط والاستثناءات (الإدارة ونائب المدير) */
  incubatorAdmin: (r?: Role) => is(r, ['admin', 'deputy']),
  /** البوفيه: المشتريات والجرد والتحصيل */
  buffet: (r?: Role) => is(r, ['admin', 'deputy', 'secretary', 'registrar']),
  buffetRead: (r?: Role) => is(r, ['admin', 'deputy', 'secretary', 'registrar', 'accountant']),
  /** رؤية الصناديق والأرصدة المالية */
  boxes: (r?: Role) => is(r, ['admin', 'deputy', 'accountant']),
  /** سجل العمليات */
  audit: (r?: Role) => is(r, ['admin', 'deputy']),
  /** البصمة: كل موظف يبصم لنفسه (عدا حساب الوكيل) */
  attendance: (r?: Role) => !!r && r !== 'ai_agent',
  /** متابعة حضور الجميع والتقارير والتصحيح والدوام */
  attendanceAdmin: (r?: Role) => is(r, ['admin', 'deputy']),
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  admin: 'كل الصلاحيات، وإدارة المستخدمين والإعدادات، وترحيل الأرشيف',
  deputy: 'كل البيانات والمالية والإعدادات والحذف، دون إدارة المستخدمين',
  accountant: 'قسم المالية كاملا دون حذف، وتسجيل دفعات الطلاب، وقراءة الطلاب والدورات والمبيعات للمطابقة',
  registrar: 'الطلاب والعملاء، إنشاء وتعديل الدورات، التسجيل والمدفوعات، الحضور، المنتجات، متابعة المطلوب تحصيله (بدون المالية)',
  secretary: 'نفس صلاحيات مسؤول التسجيل: الطلاب والعملاء، الدورات، التسجيل والمدفوعات، الحضور، المنتجات، متابعة المطلوب تحصيله (بدون المالية)',
  trainer: 'دوراته فقط: قائمة الطلاب وتحضير الحضور والغياب',
  ai_agent: 'حساب لوكيل ذكي يعمل من حاسوبك: يقرأ المالية ويُدخل قيودا كمسودات فقط باسم "ذكاء اصطناعي" بانتظار اعتماد المحاسب. بدون حذف أو إعدادات',
};
