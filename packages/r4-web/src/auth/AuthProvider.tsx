import { useState, useEffect, useRef, useCallback, createContext, useContext, type ReactNode } from "react";
import {
  afterLoad,
  afterSessionCheck,
  afterSignOut,
  INITIAL_AUTH,
  type AuthState,
  type AuthStatus,
} from "./authState";
import { SESSION_CHECK_EVENT } from "../companion/gateway";
import { endSession, loadSession, type Session, type UserInfo } from "./session";

export type { AuthStatus };

interface AuthContextValue extends AuthState {
  login: (apiKeyName: string, baseUrl: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Ask the edge again who is signed in. */
  refresh: () => Promise<void>;
  /** Ask the edge again, and leave what is shown when it does not answer. */
  recheck: () => Promise<void>;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be inside AuthProvider");
  return ctx;
}

type Rule = (state: AuthState, session: Session) => AuthState;

/** Ask the edge when a request was refused with 401; one question at a time. */
function useSessionCheck(apply: (rule: Rule, session: Session) => void) {
  const asking = useRef(false);
  useEffect(() => {
    const check = async () => {
      if (asking.current) return;
      asking.current = true;
      try {
        apply(afterSessionCheck, await loadSession());
      } finally {
        asking.current = false;
      }
    };
    const onRefused = () => void check();
    window.addEventListener(SESSION_CHECK_EVENT, onRefused);
    return () => window.removeEventListener(SESSION_CHECK_EVENT, onRefused);
  }, [apply]);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(INITIAL_AUTH);
  const apply = useCallback(
    (rule: Rule, session: Session) => setState((current) => rule(current, session)),
    [],
  );
  const setStatus = (status: AuthStatus) => setState((current) => ({ ...current, status }));

  const refresh = useCallback(async () => apply(afterLoad, await loadSession()), [apply]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const recheck = useCallback(async () => apply(afterSessionCheck, await loadSession()), [apply]);
  useSessionCheck(apply);

  const login = async (apiKeyName: string, baseUrl: string) => {
    setStatus("loading");
    try {
      const resp = await fetch(`${baseUrl}/gw/ops/ping`, {
        headers: { Authorization: `Bearer ${apiKeyName}` },
      });
      if (!resp.ok) {
        setStatus("unauthenticated");
        return;
      }
      // Store token for future use
      const token = apiKeyName;
      localStorage.setItem("r4_jwt_token", token);
      const info: UserInfo = {
        id: "local",
        name: apiKeyName.slice(0, 12) + "...",
        email: "",
        admin: false,
      };
      setState({ status: "authenticated", user: info, ended: false, signOutError: null });
    } catch {
      setStatus("unauthenticated");
    }
  };

  const logout = async () => apply(afterSignOut, await endSession());

  return (
    <AuthContext.Provider
      value={{ ...state, login, logout, refresh, recheck, isAuthenticated: state.status === "authenticated" }}
    >
      {children}
    </AuthContext.Provider>
  );
}
