export type Role = 'admin' | 'deputy' | 'registrar' | 'secretary' | 'trainer' | 'accountant' | 'ai_agent';
/** عملات الدورات والمنتجات */
export type Currency = 'SAR' | 'YER';
/** عملات قسم المالية: أي عملة من دليل العملات (الأساسية SAR) */
export type FinCurrency = string;

export interface UserProfile {
  id: string;
  name: string;
  username: string;
  role: Role;
  active: boolean;
  phone?: string;
  /** المواضيع التي أوقف المستخدم إشعاراتها */
  mute?: NotifyTopic[];
  /** أوقات الدوام للبصمة (تحددها الإدارة من صفحة المستخدمين) */
  schedule?: WorkSchedule;
  createdAt?: string;
  updatedAt?: string;
}

/** أوقات دوام شخص: أيام العمل والبداية والنهاية (HH:MM بتوقيت اليمن) */
export interface WorkSchedule {
  /** يُتابع حضوره بالبصمة */
  enabled: boolean;
  /** أيام العمل: 0 الأحد ... 6 السبت */
  days: number[];
  start: string;
  end: string;
  /** الفترة الثانية (المسائية). فارغة = فترة واحدة */
  start2?: string;
  end2?: string;
  /** أوقات مختلفة ليوم بعينه (start2/end2 فارغان في يوم = فترة واحدة فيه) */
  perDay?: Record<string, { start: string; end: string; start2?: string; end2?: string }>;
  /** دقائق السماح قبل احتساب التأخير */
  graceMin: number;
  /** دقائق السماح قبل احتساب الخروج المبكر */
  earlyGraceMin?: number;
  /** يشترط البصمة الحيوية (بصمة الإصبع/الوجه/قفل الجهاز) */
  requireBiometric?: boolean;
  /** تاريخ بدء المتابعة (لا غياب قبله) */
  since?: string;
}

export interface Student {
  id: string;
  name: string;
  phone: string;
  whatsapp?: string;
  gender?: string;
  city?: string;
  idNumber?: string;
  qualification?: string;
  notes?: string;
  /** العميل الموحد المرتبط (السجل الرئيسي للبيانات الشخصية) */
  customerId?: string;
  createdAt: string;
  createdBy?: string;
  updatedAt?: string;
}

export type CourseStatus = 'open' | 'running' | 'done' | 'cancelled';

export interface Course {
  id: string;
  name: string;
  trainerId: string;
  trainerName: string;
  mode: string;
  location: string;
  time: string;
  startDate: string;
  daysCount: number;
  weekdays: number[];
  sessionDates: string[];
  priceSAR: number;
  priceYER: number;
  seats: number;
  status: CourseStatus;
  /** رقم حساب الإيراد في دليل الحسابات (اختياري؛ الافتراضي حسب نوع الدورة) */
  revenueAccount?: string;
  /** الجهة المستفيدة (عميل: شركة/مدرسة/مؤسسة) إذا كانت الدورة مقدمة لها */
  customerId?: string;
  customerName?: string;
  /** تستخدم الدورة قاعة الاجتماعات (تمنع حجز القاعة في الحاضنة وقت الدورة) */
  usesMeetingRoom?: boolean;
  /** القاعة التي تستخدمها الدورة (A قاعة الأكاديمية، B قاعة المؤسسة الثانية...) */
  roomId?: string;
  /** وقت بداية ونهاية الدورة HH:MM (للتعارض مع حجز القاعة) */
  startTime?: string;
  endTime?: string;
  source?: 'archive';
  notes?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface Enrollment {
  id: string;
  courseId: string;
  courseName: string;
  studentId: string;
  studentName: string;
  studentPhone: string;
  /** العميل الموحد (يبقى studentId للتوافق) */
  customerId?: string;
  trainerId: string;
  createdAt: string;
  createdBy?: string;
}

export interface Payment {
  /** معرف ثابت للدفعة (يربطها بسند القبض في المالية) */
  id?: string;
  /** رقم سند القبض */
  receiptNo?: number;
  /** معرف القيد في المالية (fin_entries) إن وُجد */
  entryId?: string;
  /** معرف سند القبض في الأرشيف إن كانت الدفعة مطابقة لسند قديم */
  archiveRef?: string;
  /** بانتظار تثبيت المحاسب أو الإدارة في المالية */
  pending?: boolean;
  /** رفض المحاسب السند (مع السبب) — تبقى الدفعة للمعالجة ولا تُحذف */
  rejected?: boolean;
  rejectReason?: string;
  /** اسم الدافع كما كان وقت السند (لا يتغير بتعديل بيانات العميل لاحقا) */
  payerName?: string;
  amount: number;
  date: string;
  method: string;
  by: string;
  note?: string;
}

/** الحساب المالي للتسجيل (نفس معرف التسجيل) */
export interface Account {
  id: string;
  courseId: string;
  studentId: string;
  currency: Currency;
  price: number;
  discount: number;
  discountReason?: string;
  /** الجهة الدافعة إن اختلفت عن الطالب المستفيد (شركة/جهة) */
  payerId?: string;
  payerName?: string;
  payments: Payment[];
  updatedAt?: string;
}

export type Mark = 'P' | 'A' | 'L' | 'E';

export interface AttendanceDay {
  id: string;
  courseId: string;
  trainerId: string;
  day: number;
  date: string;
  marks: Record<string, Mark>;
  updatedAt?: string;
  updatedBy?: string;
}

export interface Product {
  id: string;
  name: string;
  priceSAR: number;
  priceYER: number;
  stock: number;
  notes?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface Sale {
  id: string;
  productId: string;
  productName: string;
  buyer: string;
  qty: number;
  currency: Currency;
  unitPrice: number;
  /** الخصم (مبلغ) وسببه؛ الإجمالي = السعر × الكمية - الخصم */
  discount?: number;
  discountReason?: string;
  total: number;
  paid: number;
  method: string;
  date: string;
  by: string;
  createdAt: string;
  customerId?: string;
  customerPhone?: string;
  /** سندات القبض الخاصة بهذه البيعة */
  receipts?: SaleReceipt[];
}

export interface SaleReceipt {
  no: number;
  amount: number;
  date: string;
  method: string;
  entryId: string;
  pending?: boolean;
  rejected?: boolean;
  rejectReason?: string;
  payerName?: string;
}

export interface Settings {
  academyName: string;
  academyNameEn: string;
  phone: string;
  address: string;
  paymentMethods: string[];
  defaultCurrency: Currency;
  /** ربط كل طريقة دفع بحساب صندوق/مصرف في دليل الحسابات */
  methodAccounts?: Record<string, string>;
  /** تاريخ فاصل الأرشيف: الدفعات بتاريخه أو قبله موجودة في الأرشيف ولا تُنشئ قيودا */
  cutoffDate?: string;
  /** تفعيل ربط الدفعات والمبيعات بالمالية (بعد الترحيل) */
  financeEnabled?: boolean;
  /** الخدمات التي تُقدم للعملاء وحساب إيراد كل منها */
  services?: ServiceDef[];
  /** نص رسالة تذكير السداد. المتغيرات: {الاسم} {المبلغ} {المقابل} */
  reminderText?: string;
  /** إعدادات البصمة العامة */
  attendance?: AttendanceSettings;
}

export interface AttendanceSettings {
  /** نطاق المقر: البصمة خارجه تُرفض أو تُعلَّم */
  geofence?: { lat: number; lng: number; radius: number } | null;
  /** يشترط الموقع عند البصمة */
  requireLocation?: boolean;
  /** فتح صفحة البصمة مباشرة بعد تسجيل الدخول في أيام الدوام */
  openAfterLogin?: boolean;
  /** أيام لا تُقبل بعدها طلبات تصحيح البصمة */
  requestDays?: number;
}

/* ===================== المالية ===================== */

export type AccountKind = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';

/** حساب في دليل الحسابات. المعرف = رقم الحساب */
export interface FinAccount {
  id: string;
  number: string;
  name: string;
  parent: string | null;
  kind: AccountKind;
  /** حساب تجميعي (لا تُقيد عليه حركات) */
  group: boolean;
  /** صندوق أو مصرف */
  cash?: 'box' | 'bank';
  active: boolean;
  archiveId?: number;
  note?: string;
}

export type EntryType = 'receipt' | 'payment' | 'journal' | 'compound' | 'transfer' | 'exchange' | 'opening';
export type EntrySource = 'archive' | 'manual' | 'course' | 'sale' | 'service' | 'bank' | 'opening' | 'incubator' | 'buffet' | 'adjustment';
export type EntryStatus = 'posted' | 'draft' | 'rejected';

export interface EntryLine {
  account: string;
  accountName: string;
  currency: FinCurrency;
  debit: number;
  credit: number;
  /** المعادل بالريال السعودي (العملة الأساسية) وقت التسجيل */
  base?: number;
  note?: string;
  /** الحساب الأصلي قبل دمج الحسابات (للأثر) */
  origAccount?: string;
}

/** قيد/سند مالي واحد */
export interface FinEntry {
  id: string;
  type: EntryType;
  number?: number;
  date: string;
  /** YYYY-MM للتصفية والإقفال */
  month: string;
  lines: EntryLine[];
  /** أرقام الحسابات الواردة في القيد (للبحث في كشف الحساب) */
  accounts: string[];
  currencies: FinCurrency[];
  /** المبلغ والعملة الرئيسيان للعرض */
  amount: number;
  currency: FinCurrency;
  /** إجمالي القيد بالريال السعودي */
  baseAmount?: number;
  /** حساب الصندوق/المصرف في السندات */
  cashAccount?: string;
  person?: string;
  notes?: string;
  ref?: string;
  source: EntrySource;
  status: EntryStatus;
  by: string;
  createdAt: string;
  updatedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  rejectReason?: string;
  /** هوية مصدر الاستيراد (مستقلة عن الصندوق): المصدر|الحساب الأصلي|العملة */
  importSource?: string;
  importBatch?: string;
  /** مفتاح القفل الثابت للحركة المستوردة */
  importKey?: string;
  /** طريقة الدفع الأصلية كما كُتبت */
  method?: string;
  /** وُسمت مكررا محتملا: لا تدخل التثبيت الجماعي */
  dupFlag?: string;
  /** القيمة بالريال السعودي كما في النظام القديم (للأرشيف) */
  archiveSAR?: number;
  links?: { courseId?: string; studentId?: string; enrollmentId?: string; paymentId?: string; saleId?: string; debtId?: string; orderId?: string; customerId?: string; sessionId?: string; incMoveId?: string; bufId?: string; bankEntryId?: string };
}

/** الرصيد لكل حساب: بكل عملة أصلية + المفتاح BASE للمعادل بالسعودي */
export type Balances = Record<string, Record<string, number>>;

/** حالة الشهر: الإقفال وأرصدة الإقفال التراكمية (مدين - دائن) */
export interface FinMonth {
  id: string;
  locked: boolean;
  lockedBy?: string;
  lockedAt?: string;
  closing?: Balances;
}

export interface FinCounters {
  receipt: number;
  payment: number;
  journal: number;
}

/* ===================== الإشعارات والمهام والديون والعملاء ===================== */

export type NotifyTopic = 'payments' | 'finance' | 'debts' | 'tasks' | 'enrollments';

/** إشعار لمستخدم واحد (يُنسخ لكل مستلم) */
export interface AppNotification {
  id: string;
  to: string;
  from: string;
  fromName: string;
  topic: NotifyTopic;
  title: string;
  body: string;
  link?: string;
  read: boolean;
  createdAt: string;
}

export type TaskStatus = 'open' | 'submitted' | 'done' | 'returned';

export interface Task {
  id: string;
  title: string;
  details?: string;
  assignee: string;
  assigneeName: string;
  createdBy: string;
  createdByName: string;
  dueDate?: string;
  status: TaskStatus;
  doneNote?: string;
  reviewNote?: string;
  history: { at: string; by: string; action: string; note?: string }[];
  createdAt: string;
  updatedAt?: string;
}

export interface DebtPayment {
  amount: number;
  date: string;
  cashAccount: string;
  by: string;
  entryId?: string;
  pending?: boolean;
  note?: string;
}

/** دين: لنا (in) أو علينا (out) */
export interface Debt {
  id: string;
  direction: 'in' | 'out';
  party: string;
  phone?: string;
  /** العميل الموحد إن كان الدين لعميل */
  customerId?: string;
  /** الدين ناشئ عن مصدر آخر (جلسة حاضنة/بيعة...) فلا يُحسب مرتين في المطلوب تحصيله */
  originRef?: string;
  amount: number;
  currency: FinCurrency;
  reason: string;
  /** الحساب المقابل في دليل الحسابات (سلف/ذمم/مصروف/إيراد) */
  account: string;
  date: string;
  dueDate?: string;
  /** requested: طلب صرف بانتظار المحاسب، open: قائم، closed: مسدد */
  status: 'requested' | 'open' | 'closed';
  disbursedEntryId?: string;
  payments: DebtPayment[];
  createdBy: string;
  createdAt: string;
  notes?: string;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  /** رقم العميل المتسلسل */
  customerNo?: number;
  whatsapp?: string;
  gender?: string;
  idNumber?: string;
  qualification?: string;
  /** مفاتيح البحث المطبعة */
  phoneKey?: string;
  nameKey?: string;
  /** معرفات سجلات الطالب القديمة المرتبطة بهذا العميل */
  studentIds?: string[];
  updatedAt?: string;
  /** فرد / شركة / جهة حكومية / مدرسة / مؤسسة */
  type: string;
  /** الشخص المسؤول في الجهة */
  contact?: string;
  city?: string;
  notes?: string;
  source?: 'archive';
  createdAt: string;
  createdBy?: string;
}

export interface OrderReceipt {
  no?: number;
  amount: number;
  date: string;
  method: string;
  entryId?: string;
  archiveRef?: string;
  pending?: boolean;
  rejected?: boolean;
  rejectReason?: string;
  payerName?: string;
}

/** طلب خدمة لعميل (اشتراك، استشارة، إعلان...) */
export interface Order {
  id: string;
  customerId: string;
  /** إذا كان الطلب دورة مقدمة لجهة */
  courseId?: string;
  customerName: string;
  customerPhone?: string;
  service: string;
  revenueAccount: string;
  date: string;
  currency: FinCurrency;
  total: number;
  paid: number;
  receipts: OrderReceipt[];
  notes?: string;
  by: string;
  source?: 'archive';
  createdAt: string;
}

export interface ServiceDef {
  name: string;
  account: string;
}
