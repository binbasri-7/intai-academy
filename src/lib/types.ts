export type Role = 'admin' | 'deputy' | 'registrar' | 'secretary' | 'trainer' | 'accountant' | 'ai_agent';
/** عملات الدورات والمنتجات */
export type Currency = 'SAR' | 'YER';
/** عملات قسم المالية (الدولار في المالية فقط) */
export type FinCurrency = Currency | 'USD';

export interface UserProfile {
  id: string;
  name: string;
  username: string;
  role: Role;
  active: boolean;
  phone?: string;
  createdAt?: string;
  updatedAt?: string;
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
  total: number;
  paid: number;
  method: string;
  date: string;
  by: string;
  createdAt: string;
  /** سندات القبض الخاصة بهذه البيعة */
  receipts?: SaleReceipt[];
}

export interface SaleReceipt {
  no: number;
  amount: number;
  date: string;
  method: string;
  entryId: string;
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

export type EntryType = 'receipt' | 'payment' | 'transfer' | 'exchange' | 'journal' | 'opening';
export type EntrySource = 'archive' | 'manual' | 'course' | 'sale' | 'bank' | 'opening';

export interface EntryLine {
  account: string;
  accountName: string;
  currency: FinCurrency;
  debit: number;
  credit: number;
  note?: string;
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
  /** حساب الصندوق/المصرف في السندات */
  cashAccount?: string;
  person?: string;
  notes?: string;
  ref?: string;
  source: EntrySource;
  status: 'posted' | 'draft';
  by: string;
  createdAt: string;
  updatedAt?: string;
  approvedBy?: string;
  /** القيمة بالريال السعودي كما في النظام القديم (للأرشيف) */
  archiveSAR?: number;
  links?: { courseId?: string; studentId?: string; enrollmentId?: string; paymentId?: string; saleId?: string };
}

export type Balances = Record<string, Partial<Record<FinCurrency, number>>>;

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
