import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from './firebase';
import type { UserProfile } from './types';
import { resetStore } from './store';
import { clearDirty } from './session';
import { broadcastLogout, clearLocalDrafts, expired } from './idle';
import { audit, setAuditActor } from './audit';

interface AuthState {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  problem?: string;
  logout: (reason?: 'manual' | 'idle' | 'remote') => Promise<void>;
}

const Ctx = createContext<AuthState>({ user: null, profile: null, loading: true, logout: async () => {} });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string>();

  useEffect(() => {
    let unsubProfile: (() => void) | undefined;
    const unsub = onAuthStateChanged(auth, (u) => {
      unsubProfile?.();
      // فتح التطبيق أو إعادة تحميله بعد خمول أكثر من 5 دقائق: خروج قبل عرض أي بيانات
      if (u && expired()) {
        setUser(null);
        setProfile(null);
        setLoading(true);
        resetStore();
        clearLocalDrafts();
        signOut(auth).finally(() => setLoading(false));
        return;
      }
      setUser(u);
      setProblem(undefined);
      if (!u) {
        setProfile(null);
        setLoading(false);
        resetStore();
        return;
      }
      setLoading(true);
      unsubProfile = onSnapshot(
        doc(db, 'users', u.uid),
        (snap) => {
          if (!snap.exists()) {
            setProfile(null);
            setProblem('هذا الحساب غير مضاف في النظام. تواصل مع الإدارة.');
          } else {
            const p = { id: snap.id, ...snap.data() } as UserProfile;
            if (!p.active) {
              setProfile(null);
              setProblem('تم إيقاف هذا الحساب. تواصل مع الإدارة.');
            } else {
              setProfile(p);
              setAuditActor({ name: p.name, role: p.role });
              // تسجيل الدخول يُسجل مرة واحدة بعد إدخال كلمة المرور (لا عند إعادة التحميل)
              try {
                if (sessionStorage.getItem('intai:justLoggedIn')) {
                  sessionStorage.removeItem('intai:justLoggedIn');
                  audit('auth', 'تسجيل دخول');
                }
              } catch {
                /* تخزين ممنوع */
              }
            }
          }
          setLoading(false);
        },
        () => {
          setProfile(null);
          setProblem('تعذر قراءة بيانات الحساب.');
          setLoading(false);
        }
      );
    });
    return () => {
      unsub();
      unsubProfile?.();
    };
  }, []);

  const logout = async (reason: 'manual' | 'idle' | 'remote' = 'manual') => {
    await audit('auth', reason === 'idle' ? 'خروج آلي لعدم النشاط' : reason === 'remote' ? 'خروج من تبويب آخر' : 'تسجيل خروج');
    setAuditActor(null);
    resetStore();
    clearDirty();
    broadcastLogout();
    clearLocalDrafts();
    await signOut(auth);
  };

  return <Ctx.Provider value={{ user, profile, loading, problem, logout }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
