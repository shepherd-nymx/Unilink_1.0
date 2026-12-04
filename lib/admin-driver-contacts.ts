import { Platform } from 'react-native';
import { supabase } from './supabase';

const STORAGE_KEY = 'unilink_admin_driver_contacts';
let nativeToken: string | null = null;

export function saveDriverContactToken(token: string): void {
  nativeToken = token;
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    try { window.sessionStorage.setItem(STORAGE_KEY, token); } catch {}
  }
}

export function getDriverContactToken(): string | null {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    try { return window.sessionStorage.getItem(STORAGE_KEY) ?? nativeToken; } catch {}
  }
  return nativeToken;
}

export async function signOutOfDriverContacts(): Promise<void> {
  const token = getDriverContactToken();
  nativeToken = null;
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    try { window.sessionStorage.removeItem(STORAGE_KEY); } catch {}
  }
  if (token) await supabase.rpc('sign_out_of_driver_contacts', { p_token: token });
}
