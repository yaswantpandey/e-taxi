import { createContext, useContext, useEffect, useState } from 'react';
import { auth } from '../lib/api';
import { closeSocket } from '../lib/socket';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true, role: null, user: null });

  useEffect(() => {
    const unsub = auth.subscribe((s) => setState({ loading: false, role: s.role, user: s.user }));
    auth.restore().finally(() => setState((cur) => ({ ...cur, loading: false, ...(auth.get().role ? { role: auth.get().role, user: auth.get().user } : {}) })));
    return unsub;
  }, []);

  const value = {
    ...state,
    signIn: (role, idToken) => auth.signInWithGoogle(role, idToken),
    signOut: async () => { closeSocket(); await auth.signOut(); },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
