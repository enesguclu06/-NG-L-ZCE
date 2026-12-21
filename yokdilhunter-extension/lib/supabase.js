import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config.js';
import { getWordVariations } from './lemmatizer.js';

const STORAGE_KEY = 'yokdilhunter_session';

async function getHeaders(requireAuth = false) {
  const headers = {
    'apikey': SUPABASE_ANON_KEY,
    'Content-Type': 'application/json',
  };

  if (requireAuth) {
    const session = await getSession();
    if (!session || !session.access_token) {
      throw new Error('Not authenticated');
    }
    headers['Authorization'] = `Bearer ${session.access_token}`;
  }

  return headers;
}

export async function login(email, password) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: await getHeaders(false),
    body: JSON.stringify({ email, password }),
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || data.msg || 'Giriş başarısız');

  data.created_at = Math.floor(Date.now() / 1000);
  await chrome.storage.local.set({ [STORAGE_KEY]: data });
  return data;
}

export async function logout() {
  await chrome.storage.local.remove(STORAGE_KEY);
}

export async function getSession() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const session = result[STORAGE_KEY];

  if (!session) return null;

  // Check if token is expired (giving a 5 min buffer)
  const expiresAt = (session.created_at || Math.floor(Date.now() / 1000)) + session.expires_in;
  const now = Math.floor(Date.now() / 1000);

  if (now >= expiresAt - 300) {
    // Attempt refresh
    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: await getHeaders(false),
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error('Refresh failed');
      
      data.created_at = now;
      await chrome.storage.local.set({ [STORAGE_KEY]: data });
      return data;
    } catch (e) {
      console.error('Failed to refresh token:', e);
      await logout();
      return null;
    }
  }

  return session;
}

export async function checkDuplicate(english_word) {
  const session = await getSession();
  if (!session) throw new Error('Not authenticated');

  const variations = getWordVariations(english_word.trim());
  const filterClauses = variations.slice(0, 30).map(v => `english_word.ilike.${encodeURIComponent(v)}`).join(',');

  const res = await fetch(`${SUPABASE_URL}/rest/v1/words?user_id=eq.${session.user.id}&or=(${filterClauses})&select=id,english_word&limit=1`, {
    method: 'GET',
    headers: await getHeaders(true),
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Duplicate check failed');

  if (data.length > 0) {
    const existing = data[0].english_word;
    const isExact = existing.trim().toLowerCase() === english_word.trim().toLowerCase();
    return { isDuplicate: true, existingWord: existing, isExact };
  }

  return { isDuplicate: false };
}

export async function saveWord(payload) {
  const session = await getSession();
  if (!session) throw new Error('Not authenticated');
  
  payload.user_id = session.user.id;

  const headers = {
    ...(await getHeaders(true)),
    'Prefer': 'return=representation'
  };

  let res = await fetch(`${SUPABASE_URL}/rest/v1/words`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  let data = await res.json();
  if (!res.ok && ('word_family' in payload || 'collocations' in payload) && /word_family|collocations|PGRST204|column/i.test(`${data?.code || ''} ${data?.message || ''}`)) {
    const { word_family: _wf, collocations: _col, ...fallbackPayload } = payload;
    res = await fetch(`${SUPABASE_URL}/rest/v1/words`, {
      method: 'POST',
      headers,
      body: JSON.stringify(fallbackPayload),
    });
    data = await res.json();
  }

  if (!res.ok) throw new Error(data.message || 'Kelime kaydedilemedi');

  return data[0];
}

export async function getRecentWords(limit = 5) {
  const session = await getSession();
  if (!session) throw new Error('Not authenticated');

  const res = await fetch(`${SUPABASE_URL}/rest/v1/words?user_id=eq.${session.user.id}&select=*&order=created_at.desc&limit=${limit}`, {
    method: 'GET',
    headers: await getHeaders(true),
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Son kelimeler alınamadı');

  return data;
}

export async function getAllUserWords() {
  const session = await getSession();
  if (!session) return [];

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/words?user_id=eq.${session.user.id}&select=id,english_word,turkish_translation,difficulty,definition&limit=10000`, {
      method: 'GET',
      headers: await getHeaders(true)
    });
    if (!res.ok) {
      console.warn('Failed to fetch all user words:', res.status, res.statusText);
      return [];
    }
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('Error fetching all user words:', err);
    return [];
  }
}

export async function updateWordDifficulty(word, newDifficulty) {
  const session = await getSession();
  if (!session) throw new Error('Not authenticated');

  const cleanWord = (word || '').trim().toLowerCase();
  const payload = {
    difficulty: newDifficulty,
    last_reviewed_at: new Date().toISOString(),
  };

  if (newDifficulty === 'mastered') {
    payload.interval_days = 365;
    payload.next_review_at = new Date(Date.now() + 365 * 86400000).toISOString();
  } else if (newDifficulty === 'easy') {
    payload.interval_days = 10;
    payload.next_review_at = new Date(Date.now() + 10 * 86400000).toISOString();
  } else if (newDifficulty === 'medium') {
    payload.interval_days = 3;
    payload.next_review_at = new Date(Date.now() + 3 * 86400000).toISOString();
  } else if (newDifficulty === 'hard') {
    payload.interval_days = 1;
    payload.next_review_at = new Date(Date.now() + 86400000).toISOString();
  } else {
    payload.interval_days = 1;
    payload.next_review_at = new Date().toISOString();
  }

  const res = await fetch(`${SUPABASE_URL}/rest/v1/words?user_id=eq.${session.user.id}&english_word=ilike.${encodeURIComponent(cleanWord)}`, {
    method: 'PATCH',
    headers: {
      ...(await getHeaders(true)),
      'Prefer': 'return=representation',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.message || 'Zorluk derecesi güncellenemedi');
  }

  const updatedRows = await res.json().catch(() => []);
  return updatedRows[0] || payload;
}


