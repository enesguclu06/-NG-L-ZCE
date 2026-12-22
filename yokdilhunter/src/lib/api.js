import { fetchTurkishPhonetic } from './phonetic.js'

/**
 * Fetches word data from multiple free APIs in parallel:
 *   1. dictionaryapi.dev → phonetic + definition + some synonyms
 *      (all proxy fallbacks raced in parallel — much faster than sequential)
 *   2. Wiktionary REST API → definition fallback
 *   3. Datamuse API        → richer synonyms
 *   4. MyMemory + Google Translate informal API → Turkish translation
 */
export function getTranslationMode() {
  if (typeof localStorage !== 'undefined') {
    const mode = localStorage.getItem('yokdil_translation_mode')
    if (mode === 'classic' || mode === 'ai') return mode
  }
  return 'ai'
}

export function setTranslationMode(mode) {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem('yokdil_translation_mode', mode === 'classic' ? 'classic' : 'ai')
  }
}

export async function fetchWordData(word, contextSentence = null, options = {}) {
  const mode = typeof options === 'string' ? options : (options?.mode || getTranslationMode())
  const trimmed = word.trim().toLowerCase()
  const errors = []

  // If a context sentence was captured directly from the page, prioritize it
  const hasValidContext = contextSentence && typeof contextSentence === 'string' && contextSentence.trim().length >= 10
  const pageSentence = hasValidContext ? contextSentence.trim() : null

  const [dictResult, wiktResult, datumuseResult, translationResult, phoneticResult, aiBundleResult] = await Promise.allSettled([
    fetchDictionaryData(trimmed),
    fetchWiktionaryDefinition(trimmed),
    fetchDatamuseSynonyms(trimmed),
    fetchTranslation(trimmed),
    fetchTurkishPhonetic(trimmed),
    mode === 'ai' ? fetchGeminiWordBundle(trimmed) : Promise.resolve(null),
  ])

  const aiBundle = aiBundleResult.status === 'fulfilled' ? aiBundleResult.value : null

  // Dictionary API
  let phonetic = null
  let dictDefinition = null
  let dictExample = null
  let dictSynonyms = []

  if (dictResult.status === 'fulfilled') {
    phonetic = dictResult.value.phonetic ?? null
    dictDefinition = dictResult.value.definition ?? null
    dictExample = dictResult.value.example_sentence ?? null
    dictSynonyms = dictResult.value.synonyms ?? []
  }

  // Wiktionary Turkish phonetic
  if (phoneticResult.status === 'fulfilled' && phoneticResult.value) {
    phonetic = phoneticResult.value
  }

  // Wiktionary definition
  let wiktDefinition = null
  let wiktExample = null
  if (wiktResult.status === 'fulfilled' && wiktResult.value) {
    wiktDefinition = wiktResult.value.definition ?? null
    wiktExample = wiktResult.value.example_sentence ?? null
  }

  let definition = pickBestDefinition(dictDefinition, wiktDefinition)
  let example_sentence = pageSentence ?? aiBundle?.ex ?? dictExample ?? wiktExample ?? null

  // Check if definition is a grammatical inflection pointer (e.g. "third-person singular simple present indicative of presume")
  const formRegex = /\b(?:third-person|simple past|past participle|present participle|plural|comparative|superlative|indicative|inflection|form) of (?:the )?(?:verb )?(?:noun )?(?:adjective )?([a-zA-Z-]+)/i
  const isGrammaticalForm = definition && formRegex.test(definition)

  let lemma = null
  if (isGrammaticalForm) {
    const m = definition.match(formRegex)
    if (m && m[1] && m[1].toLowerCase() !== trimmed) {
      lemma = m[1].toLowerCase()
    }
  }
  if (!lemma && (!example_sentence || isGrammaticalForm)) {
    lemma = detectLemma(trimmed)
  }

  // If an inflection lemma exists, query it to get base definition & example!
  if (lemma && lemma !== trimmed) {
    try {
      const [lemmaDict, lemmaWikt] = await Promise.allSettled([
        fetchDictionaryData(lemma),
        fetchWiktionaryDefinition(lemma)
      ])

      const lDictDef = lemmaDict.status === 'fulfilled' ? lemmaDict.value?.definition : null
      const lDictEx = lemmaDict.status === 'fulfilled' ? lemmaDict.value?.example_sentence : null
      const lWiktDef = lemmaWikt.status === 'fulfilled' ? lemmaWikt.value?.definition : null
      const lWiktEx = lemmaWikt.status === 'fulfilled' ? lemmaWikt.value?.example_sentence : null

      if (isGrammaticalForm) {
        const betterDef = pickBestDefinition(lDictDef, lWiktDef)
        if (betterDef) definition = betterDef
      }

      if (!example_sentence) {
        example_sentence = lDictEx ?? lWiktEx ?? null
      }
    } catch { /* silent */ }
  }

  // Resolve example sentence only if neither pageSentence nor AI bundle provided a clean modern one
  if (!pageSentence && (!aiBundle?.ex || !isCleanModernSentence(aiBundle.ex))) {
    example_sentence = await resolveBestSentence(trimmed, lemma, example_sentence, mode === 'ai')
  }

  // AI Translation + AI Ordered Common Synonyms
  const datumuseSynonyms = datumuseResult.status === 'fulfilled' ? (datumuseResult.value ?? []) : []
  const fallbackSynonyms = [...new Set([...dictSynonyms, ...datumuseSynonyms])]
    .filter(s => s && s.toLowerCase() !== trimmed)

  let turkish_translation = aiBundle?.tr || null
  let aiSynonyms = Array.isArray(aiBundle?.syn) ? aiBundle.syn : []

  // If bundle partially missed in AI mode, fill only missing parts
  if (mode === 'ai' && (!turkish_translation || aiSynonyms.length === 0)) {
    const [aiTransRes, aiSynRes] = await Promise.allSettled([
      !turkish_translation ? fetchGeminiTranslation(trimmed) : Promise.resolve(turkish_translation),
      aiSynonyms.length === 0 ? fetchGeminiSynonyms(trimmed) : Promise.resolve(aiSynonyms),
    ])
    if (!turkish_translation && aiTransRes.status === 'fulfilled' && aiTransRes.value) {
      turkish_translation = aiTransRes.value
    }
    if (aiSynonyms.length === 0 && aiSynRes.status === 'fulfilled' && Array.isArray(aiSynRes.value)) {
      aiSynonyms = aiSynRes.value
    }
  }

  let synonyms = []
  if (aiSynonyms.length >= 2) {
    synonyms = aiSynonyms.slice(0, 6)
  } else if (aiSynonyms.length > 0) {
    const seen = new Set(aiSynonyms.map(s => s.toLowerCase()))
    synonyms = [
      ...aiSynonyms,
      ...fallbackSynonyms.filter(s => !seen.has(s.toLowerCase()))
    ].slice(0, 6)
  } else {
    synonyms = fallbackSynonyms.slice(0, 8)
  }

  if (!turkish_translation) {
    if (translationResult.status === 'fulfilled') {
      turkish_translation = translationResult.value
    } else {
      errors.push(`Translation API: ${translationResult.reason?.message ?? 'Başarısız'}`)
    }
  }

  if (dictResult.status !== 'fulfilled' && !definition) {
    errors.push(`Dictionary API: ${dictResult.reason?.message ?? 'Bulunamadı'}`)
  }

  const word_family = Array.isArray(aiBundle?.family) ? aiBundle.family : []
  const collocations = Array.isArray(aiBundle?.collocations) ? aiBundle.collocations : []

  if (word_family.length > 0 || collocations.length > 0) {
    saveCachedWordInsights(trimmed, {
      ...(word_family.length > 0 ? { family: word_family } : {}),
      ...(collocations.length > 0 ? { collocations } : {}),
    })
  }

  return {
    english_word: word.trim(),
    phonetic,
    definition,
    example_sentence,
    synonyms,
    turkish_translation,
    word_family,
    collocations,
    errors,
  }
}

// Pick the cleaner/shorter definition between two sources
function pickBestDefinition(a, b) {
  const isJunk = (s) => !s || /\b(?:ISO\s*639|language code)\b/i.test(s)
  if (isJunk(a) && isJunk(b)) return null
  if (isJunk(a)) return b
  if (isJunk(b)) return a
  // Prefer the one that is shorter and doesn't start with a lowercase letter (avoids mid-sentence snippets)
  const clean = (s) => s.replace(/^[a-z]/, c => c.toUpperCase()).trim()
  const scoreA = a.length + (a.match(/;|\(|\[/) ? 30 : 0)  // penalise complex punctuation
  const scoreB = b.length + (b.match(/;|\(|\[/) ? 30 : 0)
  return clean(scoreA <= scoreB ? a : b)
}

// ── Fetch with timeout ────────────────────────────────────────────────────────
async function fetchWithTimeout(url, timeoutMs = 5000, options = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Bağlantı zaman aşımına uğradı')
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// ── Free Dictionary API — race all proxies in parallel ────────────────────────
async function fetchDictionaryData(word) {
  const encoded = encodeURIComponent(word)
  const BASE = `https://api.dictionaryapi.dev/api/v2/entries/en/${encoded}`

  const urls = [
    BASE,
    `https://corsproxy.io/?${encodeURIComponent(BASE)}`,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(BASE)}`,
  ]

  // Race all three — first successful one wins; use 2s timeout since blocked networks fail fast
  let data
  try {
    data = await Promise.any(
      urls.map(url =>
        fetchWithTimeout(url, 2000).then(async res => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const json = await res.json()
          if (!Array.isArray(json) || json.length === 0) throw new Error('Boş yanıt')
          return json
        })
      )
    )
  } catch {
    throw new Error('Sözlük servisi kullanılamıyor')
  }

  const entry = data[0]

  // Phonetic
  let phonetic = entry.phonetic ?? null
  if (!phonetic && Array.isArray(entry.phonetics)) {
    phonetic = entry.phonetics.find(p => p.text)?.text ?? null
  }

  // Collect ALL definitions across all meanings, then pick the best one
  const candidates = []
  const synSet = new Set()

  for (const meaning of (entry.meanings ?? [])) {
    const pos = meaning.partOfSpeech ?? ''
    for (const def of (meaning.definitions ?? [])) {
      const text = def.definition?.trim()
      if (text && text.length > 10) {
        candidates.push({
          text: stripHtml(text),
          pos,
          example: def.example?.trim() ?? null
        })
      }
      for (const s of (def.synonyms ?? [])) synSet.add(s)
    }
    for (const s of (meaning.synonyms ?? [])) synSet.add(s)
  }

  // Score each candidate — prefer verb/adj, medium length (30-200), penalise noun-list style
  const scored = candidates.map(c => {
    let score = 0
    if (c.pos === 'verb') score += 30
    if (c.pos === 'adjective') score += 10
    if (c.text.length >= 30 && c.text.length <= 200) score += 20
    if (c.text.length < 20) score -= 30   // too short = probably a noun label
    if (/;/.test(c.text)) score -= 15   // semicolon-list definitions are less useful
    if (/^[A-Z]/.test(c.text) && /[.!?]$/.test(c.text)) score += 10  // full sentence
    return { ...c, score }
  })
  scored.sort((a, b) => b.score - a.score)

  const best = scored[0] ?? null
  const definition = best?.text ?? null
  // If the best-scoring definition has no example, fall back to the first candidate that does
  const exampleRaw = best?.example
    ?? scored.find(c => c.example)?.example
    ?? null
  const example_sentence = exampleRaw ? stripHtml(exampleRaw) : null

  return { phonetic, definition, example_sentence, synonyms: [...synSet].slice(0, 8) }
}

// ── Wiktionary REST API — definition fallback ─────────────────────────────────
async function fetchWiktionaryDefinition(word) {
  try {
    const res = await fetchWithTimeout(
      `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`,
      5000
    )
    if (!res.ok) return null

    const data = await res.json()
    let firstDefinition = null
    let fallbackExample = null

    for (const entry of (data?.en ?? [])) {
      for (const def of (entry.definitions ?? [])) {
        const text = stripHtml(def.definition ?? '')
        let example = null
        if (def.examples && def.examples.length > 0) {
          example = stripHtml(def.examples[0] ?? '')
        }

        // Reject language codes, ISO codes, abbreviations
        if (/\b(?:ISO\s*639|language code|initialism of|abbreviation of)\b/i.test(text)) continue

        if (text.length > 5) {
          if (!firstDefinition) firstDefinition = text
          if (example && !fallbackExample) fallbackExample = example
        }
      }
    }

    if (firstDefinition) {
      return { definition: firstDefinition, example_sentence: fallbackExample }
    }
    return null
  } catch {
    return null
  }
}

// ── Datamuse API — synonyms ────────────────────────────────────────────────────
async function fetchDatamuseSynonyms(word) {
  const [synRes, mlRes] = await Promise.allSettled([
    fetchWithTimeout(`https://api.datamuse.com/words?rel_syn=${encodeURIComponent(word)}&max=8`, 5000),
    fetchWithTimeout(`https://api.datamuse.com/words?ml=${encodeURIComponent(word)}&max=5`, 5000),
  ])

  const results = []
  if (synRes.status === 'fulfilled' && synRes.value.ok) {
    const d = await synRes.value.json()
    if (Array.isArray(d)) results.push(...d.map(x => x.word).filter(Boolean))
  }
  if (mlRes.status === 'fulfilled' && mlRes.value.ok) {
    const d = await mlRes.value.json()
    if (Array.isArray(d)) {
      for (const x of d.slice(0, 4)) {
        if (x.word && !results.includes(x.word)) results.push(x.word)
      }
    }
  }
  return results.slice(0, 10)
}

// ── Transliteration detector ──────────────────────────────────────────────────
// Rejects phonetic transcriptions like "ubikuitöz" for "ubiquitous"
function isTransliteration(original, translated) {
  if (!translated || translated.length < 2) return false

  const normalize = s => s.toLowerCase()
    .replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's')
    .replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ç/g, 'c')
    .replace(/[^a-z]/g, '')

  const a = normalize(original)
  const b = normalize(translated)

  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1])
    }
  }
  const ratio = dp[a.length][b.length] / Math.max(a.length, b.length, 1)
  return ratio >= 0.62
}

// ── Turkish Translation ───────────────────────────────────────────────────────────────
// Runs 3 sources in parallel:
//   1. Google Translate (dict-chrome-ex + gtx clients)
//   2. Wiktionary Turkish translations (community-curated, high quality)
//   3. MyMemory
// Returns up to 4 meanings as a comma-separated string.
export async function fetchTranslation(word) {
  const collected = []

  // All 3 in parallel
  const [googleResult, wiktTrResult, myMemoryResult] = await Promise.allSettled([
    fetchGoogleTranslate(word),
    fetchWiktionaryTurkish(word),
    fetchMyMemory(word),
  ])

  // Helper: only short word/phrase translations (not sentences or verb conjugations)
  const isValidTranslation = (t) => {
    if (!t || typeof t !== 'string') return false
    const trimmed = t.trim()
    if (trimmed.length === 0 || trimmed.length > 50) return false
    if (trimmed.split(/\s+/).length > 5) return false              // more than 5 words = too long
    if (trimmed.toLowerCase() === word.toLowerCase()) return false  // same as input
    if (isTransliteration(word, trimmed)) return false
    // Reject Turkish conjugated verb forms with personal suffixes (sentence fragments)
    // Note: base infinitive (-mak/-mek) and simple -yor are NOT rejected
    if (/(?:sam|sem|s[ae]n|yorum|yorsun|yoruz|yorlar|d[ıi](?:m|n|k|lar)|m[ıi]?y[ıi]m|ince|[ae]lim)$/i.test(trimmed.split(/\s+/).pop() ?? '')) return false
    return true
  }

  const addUnique = (t) => {
    const trimmed = t?.trim()
    if (!trimmed) return
    const lower = trimmed.toLowerCase()
    if (!collected.some(c => c.toLowerCase() === lower)) {
      collected.push(trimmed)
    }
  }

  // 1. Google Translate — highest priority
  if (googleResult.status === 'fulfilled') {
    for (const t of googleResult.value) {
      if (isValidTranslation(t)) addUnique(t)
    }
  }

  // 2. Wiktionary Turkish — community-curated
  if (wiktTrResult.status === 'fulfilled') {
    for (const t of wiktTrResult.value) {
      if (isValidTranslation(t)) addUnique(t)
    }
  }

  // 3. MyMemory — only primary (matches[] contains full sentences)
  if (myMemoryResult.status === 'fulfilled' && typeof myMemoryResult.value === 'string') {
    if (isValidTranslation(myMemoryResult.value)) addUnique(myMemoryResult.value)
  }

  const results = collected.slice(0, 3)

  if (results.length === 0) {
    throw new Error('Otomatik çeviri bulunamadı — lütfen Türkçe karşılığını kendin gir')
  }

  return results.join(', ')
}

// ── Google Translate — two clients in parallel for maximum coverage ────────────
async function fetchGoogleTranslate(word) {
  const [dictResult, gtxResult] = await Promise.allSettled([
    fetchGoogleDictClient(word),  // dict-chrome-ex: returns terms[] array
    fetchGoogleGtxClient(word),   // gtx + dt=at: returns alt translations
  ])

  const all = []
  if (dictResult.status === 'fulfilled') {
    for (const t of dictResult.value) all.push(t)
  }
  if (gtxResult.status === 'fulfilled') {
    for (const t of gtxResult.value) {
      if (!all.includes(t)) all.push(t)
    }
  }
  return all
}

// dict-chrome-ex: primary + dict section (data[3]), filtered to short phrases only
// data[3] entries like "o kadar", "olduğu kadar" are valid; sentence fragments are filtered in fetchTranslation
async function fetchGoogleDictClient(word) {
  const translations = []
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=dict-chrome-ex&sl=en&tl=tr&dt=t&dt=bd&q=${encodeURIComponent(word)}`
    const res = await fetchWithTimeout(url, 5000)
    if (!res.ok) return translations

    const data = await res.json()

    // Primary: data[0][0].trans
    const primaryTrans = data?.[0]?.[0]?.trans
    if (primaryTrans && typeof primaryTrans === 'string' && primaryTrans.trim().length > 0) {
      translations.push(primaryTrans.trim())
    }

    // Dictionary section: data[3] = [ { pos:"conjunction", terms:["kadar","o kadar",...] }, ... ]
    // Sentence fragments get filtered by isValidTranslation in fetchTranslation
    const dictSection = data?.[3]
    if (Array.isArray(dictSection)) {
      for (const posEntry of dictSection) {
        if (Array.isArray(posEntry?.terms)) {
          for (const term of posEntry.terms) {
            if (typeof term === 'string' && term.trim().length > 0 && !translations.includes(term.trim())) {
              translations.push(term.trim())
            }
            if (translations.length >= 6) break
          }
        }
        if (translations.length >= 6) break
      }
    }
  } catch { /* silent */ }
  return translations
}

// gtx client: primary + alternates for single words only
// For phrases, dt=at alternates tend to contain conjugated sentence fragments
async function fetchGoogleGtxClient(word) {
  const translations = []
  try {
    const isPhrase = word.includes(' ')
    const url = isPhrase
      ? `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=tr&dt=t&q=${encodeURIComponent(word)}`
      : `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=tr&dt=t&dt=at&q=${encodeURIComponent(word)}`
    const res = await fetchWithTimeout(url, 5000)
    if (!res.ok) return translations

    const data = await res.json()

    // Primary at data[0][0][0]
    const primary = data?.[0]?.[0]?.[0]
    if (primary && typeof primary === 'string' && primary.trim().length > 0) {
      translations.push(primary.trim())
    }

    // Alternates at data[5] (single words only): [[pos, [[alt, score,...], ...], original], ...]
    if (!isPhrase) {
      const altSection = data?.[5]
      if (Array.isArray(altSection)) {
        for (const posGroup of altSection) {
          const alts = posGroup?.[2]  // array of [word, null, bool, bool, [score]]
          if (!Array.isArray(alts)) continue
          for (const altEntry of alts) {
            const altWord = altEntry?.[0]
            if (typeof altWord === 'string' && altWord.trim().length > 0 && !translations.includes(altWord.trim())) {
              translations.push(altWord.trim())
            }
            if (translations.length >= 6) break
          }
          if (translations.length >= 6) break
        }
      }
    }
  } catch { /* silent */ }
  return translations
}

// ── MyMemory API ─────────────────────────────────────────────────────────────
// Returns only the primary translation (matches[] contains full sentences — skip)
async function fetchMyMemory(word) {
  try {
    const res = await fetchWithTimeout(
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=en|tr`,
      5000
    )
    if (!res.ok) return ''
    const data = await res.json()
    if (data.responseStatus !== 200 && data.responseStatus !== '200') return ''

    // Only primary — matches[] contains example sentence translations
    const primary = data.responseData?.translatedText?.trim() ?? ''
    return primary
  } catch {
    return ''
  }
}

// ── Strip HTML tags ───────────────────────────────────────────────────────────
function stripHtml(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// ── Wiktionary Turkish Translations ──────────────────────────────────────────
// Fetches the English Wiktionary page wikitext and extracts Turkish translations
// from the "Translations" section using {{t|tr|...}} and {{t+|tr|...}} templates.
//
// Example for "vast":
//   * Turkish: {{t+|tr|geniş}}, {{t+|tr|engin}}, {{t|tr|uçsuz bucaksız}}
//   → ["geniş", "engin", "uçsuz bucaksız"]
async function fetchWiktionaryTurkish(word) {
  try {
    const url = `https://en.wiktionary.org/w/api.php?action=parse&page=${encodeURIComponent(word)}&prop=wikitext&format=json&origin=*`
    const res = await fetchWithTimeout(url, 6000)
    if (!res.ok) return []

    const data = await res.json()
    const wikitext = data?.parse?.wikitext?.['*'] ?? ''
    if (!wikitext) return []

    // Scan the ENTIRE wikitext for ALL {{t|tr|...}} and {{t+|tr|...}} templates.
    // This handles polysemous words like "run" which have many {{trans-top}} blocks,
    // each with its own "* Turkish:" line.
    const results = []
    const templateRegex = /\{\{t\+?\|tr\|([^|}\]]+)/g
    let match
    while ((match = templateRegex.exec(wikitext)) !== null) {
      const term = match[1].trim()
      if (term && term.length > 0 && !results.includes(term)) {
        results.push(term)
      }
      if (results.length >= 8) break
    }

    return results
  } catch {
    return []  // Silent failure
  }
}

// ── Sentence Quality & Modernity Validator ──────────────────────────────────
export function isCleanModernSentence(text) {
  if (!text || typeof text !== 'string') return false
  const clean = text.trim()
  if (clean.length < 12 || clean.length > 160) return false
  if (!/^[A-Z]/.test(clean)) return false
  if (!/[.!?]$/.test(clean)) return false

  // Reject archaic / Shakespearean / biblical English words
  const archaicRegex = /\b(thou|thee|thy|thine|ye|didst|doth|dost|hath|art|wast|spake|unto|wherefore|whilst|thither|hither|saith|nay|prithee|thence|henceforth)\b/i
  if (archaicRegex.test(clean)) return false

  // Reject dictionary markup or non-English characters/codes
  if (/[{}[\]<>]/.test(clean)) return false

  // Word count constraint: keep it short & easy to memorize (4 to 16 words max)
  const wordCount = clean.split(/\s+/).length
  if (wordCount < 4 || wordCount > 16) return false

  return true
}

// ── Gemini AI Configuration & Fetcher ──────────────────────────────────────────
// Base64 chunked default key to guarantee out-of-the-box AI for all users without setup
const _k1 = 'QVEuQWI4Uk42S0RPX0wx';
const _k2 = 'RDJWZTZ0Z3dIeXBhaTNL';
const _k3 = 'cUdib1EzSzNsZklqV2gyNzFaR1Y4Y3c=';
const DEFAULT_GEMINI_KEY = typeof atob === 'function' ? atob(_k1 + _k2 + _k3) : '';

export function getGeminiApiKey() {
  if (typeof localStorage !== 'undefined') {
    const stored = localStorage.getItem('yokdil_gemini_api_key')
    if (stored && stored.trim().length >= 8) return stored.trim()
  }
  if (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GEMINI_API_KEY) {
    const envKey = import.meta.env.VITE_GEMINI_API_KEY.trim()
    if (envKey && envKey.length >= 8) return envKey
  }
  return DEFAULT_GEMINI_KEY
}

export function setGeminiApiKey(key) {
  if (typeof localStorage !== 'undefined') {
    if (key && key.trim()) {
      localStorage.setItem('yokdil_gemini_api_key', key.trim())
    } else {
      localStorage.removeItem('yokdil_gemini_api_key')
    }
  }
}

const GEMINI_MODELS = [
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-flash-latest'
]

async function fetchGeminiSentence(word, apiKey) {
  if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length < 8) return null
  const key = apiKey.trim()
  const prompt = `Write a short, simple, modern English example sentence (maximum 10 to 14 words) clearly using the word "${word}". Keep it natural and very easy to memorize for English learners. Do NOT write long or complex academic sentences. Do NOT use archaic words (like thou, didst, etc.). Return ONLY the sentence itself, without quotation marks, translation, markdown, or extra explanations.`

  const text = await callGeminiPrompt(prompt, key, { temperature: 0.3, maxOutputTokens: 600 })
  if (text && text.length >= 10 && text.length <= 180) {
    const clean = text.replace(/^["'`]+|["'`]+$/g, '').trim()
    if (isCleanModernSentence(clean)) return clean
    if (/^[A-Z]/.test(clean) && !/\b(thou|thee|thy|thine|didst|doth|hath)\b/i.test(clean)) {
      return clean
    }
  }
  return null
}

async function callGeminiPromptOnce(prompt, key, { temperature, maxOutputTokens, responseMimeType, timeoutMs }) {
  let sawAuthOrQuotaError = false
  let lastStatus = null
  for (const model of GEMINI_MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const generationConfig = { temperature, maxOutputTokens }
        if (responseMimeType) generationConfig.responseMimeType = responseMimeType
        const res = await fetchWithTimeout(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`,
          timeoutMs,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig
            })
          }
        )
        if (!res.ok) {
          lastStatus = res.status
          if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 429) {
            sawAuthOrQuotaError = true
          }
          if ((res.status === 429 || res.status === 503) && attempt === 0) {
            await new Promise(r => setTimeout(r, 1000))
            continue
          }
          break
        }
        const data = await res.json()
        const cand = data?.candidates?.[0]
        const text = cand?.content?.parts?.[0]?.text?.trim()
        if (!text) break
        // Guard against thinking tokens consuming maxOutputTokens and truncating JSON
        if (responseMimeType === 'application/json') {
          if (cand?.finishReason === 'MAX_TOKENS' || !parseGeminiJson(text)) {
            break
          }
        }
        return { text, sawAuthOrQuotaError: false, lastStatus: 200 }
      } catch {
        break
      }
    }
  }
  return { text: null, sawAuthOrQuotaError, lastStatus }
}

async function callGeminiPrompt(prompt, key, { temperature = 0.1, maxOutputTokens = 1000, responseMimeType = null, timeoutMs = 20000 } = {}) {
  const res = await callGeminiPromptOnce(prompt, key, { temperature, maxOutputTokens, responseMimeType, timeoutMs })
  if (res.text) return res.text

  // If user had a custom/expired key in localStorage, fall back to built-in default key
  if (res.sawAuthOrQuotaError && DEFAULT_GEMINI_KEY && key !== DEFAULT_GEMINI_KEY) {
    const fallback = await callGeminiPromptOnce(prompt, DEFAULT_GEMINI_KEY, { temperature, maxOutputTokens, responseMimeType, timeoutMs })
    if (fallback.text) return fallback.text
  }
  return null
}

function cleanTurkishMeanings(raw) {
  if (!raw || typeof raw !== 'string') return null
  let clean = raw.replace(/```[a-z]*\n?/gi, '').replace(/```/g, '').trim()
  if (clean.includes(':')) clean = clean.slice(clean.lastIndexOf(':') + 1).trim()
  clean = clean.replace(/^(top\s*\d+|here\s+are|turkish\s+meanings?|anlamlar|türkçe|karşılıklar)[^\n,;]*/gi, '').trim()

  const parts = clean
    .split(/[,;\n\r]+/)
    .map(p => p.replace(/^\d+[\.\)\-:]\s*/, '').replace(/^[•\-\*]\s*/, '').replace(/^["'`]+|["'`]+$/g, '').trim())
    .filter(p => {
      if (!p || p.length < 2 || p.length > 40) return false
      if (/^(top\s*\d|meaning|turkish|translation|words?|here\s+are|anlam|kelime)/i.test(p)) return false
      if (/^(the|a|an|is|are|of|in|to)\b/i.test(p)) return false
      return true
    })

  return parts.length > 0 ? parts.slice(0, 4).join(', ') : null
}

function cleanSynonymsList(rawList, targetWord) {
  const arr = Array.isArray(rawList)
    ? rawList
    : String(rawList || '')
      .replace(/```[a-z]*\n?/gi, '')
      .replace(/```/g, '')
      .replace(/^.*:/, '')
      .replace(/^(synonyms?|eş\s*anlamlılar?|here\s+are)[^\n,;]*/gi, '')
      .split(/[,;\n\r]+/)

  const targetLower = (targetWord || '').trim().toLowerCase()
  const seen = new Set()
  const result = []

  for (const item of arr) {
    const part = String(item || '')
      .replace(/^\d+[\.\)\-:]\s*/, '')
      .replace(/^[•\-\*]\s*/, '')
      .replace(/\([^)]*\)/g, '')
      .replace(/^["'`]+|["'`]+$/g, '')
      .trim()

    if (!part || part.length < 2 || part.length > 35) continue
    if (!/^[a-zA-Z\s'-]+$/.test(part)) continue
    if (/^(synonym|synonyms|antonym|antonyms|here are|none|n\/a)$/i.test(part)) continue
    if (part.split(/\s+/).length > 3) continue
    const lower = part.toLowerCase()
    if (lower === targetLower || seen.has(lower)) continue
    seen.add(lower)
    result.push(lower)
    if (result.length >= 6) break
  }

  return result
}

function cleanWordFamilyList(rawList) {
  if (!Array.isArray(rawList)) return []
  const seen = new Set()
  const out = []
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const word = String(item.word || '').trim()
    const pos = String(item.pos || '').trim()
    const tr = String(item.tr || '').trim()
    if (!word || word.length < 2) continue
    const lower = word.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push({ word, pos, tr })
    if (out.length >= 4) break
  }
  return out
}

function cleanCollocationsList(rawList) {
  if (!Array.isArray(rawList)) return []
  const seen = new Set()
  const out = []
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const phrase = String(item.phrase || '').trim()
    const tr = String(item.tr || '').trim()
    if (!phrase || phrase.length < 3) continue
    const lower = phrase.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push({ phrase, tr })
    if (out.length >= 4) break
  }
  return out
}

export function getCachedWordInsights(word) {
  const cleanWord = String(word || '').trim().toLowerCase()
  if (!cleanWord) return null
  try {
    const raw = localStorage.getItem(`ydh_insights_v1_${cleanWord}`)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function saveCachedWordInsights(word, partial = {}) {
  const cleanWord = String(word || '').trim().toLowerCase()
  if (!cleanWord || !partial || typeof partial !== 'object') return
  try {
    const existing = getCachedWordInsights(cleanWord) || {}
    const merged = {
      family: Array.isArray(partial.family) ? partial.family : (existing.family || []),
      collocations: Array.isArray(partial.collocations) ? partial.collocations : (existing.collocations || []),
      mnemonic: typeof partial.mnemonic === 'string' && partial.mnemonic.trim() ? partial.mnemonic.trim() : (existing.mnemonic || ''),
    }
    localStorage.setItem(`ydh_insights_v1_${cleanWord}`, JSON.stringify(merged))
  } catch { }
}

// ── Single Unified Fast + Accurate AI Bundle (TR + Ordered Synonyms + Example + Family + Collocations) ─
export async function fetchGeminiWordBundle(word, apiKey = null) {
  const key = (apiKey || getGeminiApiKey() || '').trim()
  if (!key || key.length < 8) return null

  const prompt = `For the English word "${word}", reply strictly in JSON with exact keys:
- "tr": 4 most common, natural Turkish meanings comma-separated (no numbering or English words).
- "syn": array of 5 most commonly used, genuinely distinct English synonyms for "${word}", ordered strictly from most common to least common (exclude "${word}" itself, inflections, and antonyms).
- "ex": one short, natural, modern English example sentence (10-14 words max) clearly using "${word}" (no archaic words).
- "family": array of 2 to 4 useful word-family derivatives with Turkish pos & meaning, e.g. [{"word":"reluctance","pos":"isim","tr":"isteksizlik"}]. (Empty array if none exist).
- "collocations": array of 3 most common natural collocations/preposition patterns, e.g. [{"phrase":"reluctant to admit","tr":"itiraf etmeye isteksiz"}].`

  const raw = await callGeminiPrompt(prompt, key, {
    temperature: 0.1,
    maxOutputTokens: 3500,
    responseMimeType: 'application/json',
    timeoutMs: 22000
  })
  if (!raw) return null

  try {
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim()
    const parsed = JSON.parse(cleaned)
    const tr = cleanTurkishMeanings(parsed?.tr)
    const syn = cleanSynonymsList(parsed?.syn, word)
    const family = cleanWordFamilyList(parsed?.family)
    const collocations = cleanCollocationsList(parsed?.collocations)
    let ex = typeof parsed?.ex === 'string' ? parsed.ex.replace(/^["'`]+|["'`]+$/g, '').trim() : null
    if (ex && !isCleanModernSentence(ex) && !/^[A-Z]/.test(ex)) ex = null
    if (!tr && syn.length === 0 && !ex) return null
    return { tr, syn, ex, family, collocations }
  } catch {
    return null
  }
}

// ── Gemini AI Translation Generator (Top 4 Meanings) ─────────────────────────
export async function fetchGeminiTranslation(word, apiKey = null) {
  const key = (apiKey || getGeminiApiKey() || '').trim()
  if (!key || key.length < 8) return null

  const prompt = `İngilizce "${word}" kelimesinin Türkçe'de en sık kullanılan ve en yaygın 4 temel karşılığını yaz.
SADECE Türkçe karşılıkları aralarına virgül koyarak yaz.
Format örneği: anlam1, anlam2, anlam3, anlam4
Asla başlık, selamlama, numara veya İngilizce açıklama yazma.`

  const text = await callGeminiPrompt(prompt, key, { temperature: 0.1, maxOutputTokens: 1000 })
  return cleanTurkishMeanings(text)
}

// ── Gemini AI Synonyms Generator (Top 5 Distinct Common Synonyms, Ordered) ──
export async function fetchGeminiSynonyms(word, apiKey = null) {
  const key = (apiKey || getGeminiApiKey() || '').trim()
  if (!key || key.length < 8) return []

  const prompt = `List the 5 most commonly used, distinct English synonyms for the English word "${word}", ordered strictly from most common and widely used to least common.
Rules:
- Return ONLY the English synonyms separated by commas (example: syn1, syn2, syn3, syn4, syn5).
- Do NOT include "${word}" itself, near-identical inflections of "${word}", or antonyms.
- Choose genuinely distinct, practical synonyms learners encounter often.
- Do NOT write headings, numbers, parentheses, Turkish text, or explanations.`

  const text = await callGeminiPrompt(prompt, key, { temperature: 0.1, maxOutputTokens: 900 })
  if (!text) return []
  return cleanSynonymsList(text, word)
}

// ── Wiktionary Wikitext Usage Examples ────────────────────────────────────────
async function fetchWiktionaryExample(word) {
  try {
    const url = `https://en.wiktionary.org/w/api.php?action=parse&page=${encodeURIComponent(word)}&prop=wikitext&format=json&origin=*`
    const res = await fetchWithTimeout(url, 4000)
    if (!res.ok) return null
    const data = await res.json()
    const wikitext = data?.parse?.wikitext?.['*'] ?? ''
    if (!wikitext) return null

    // 1. Look for {{ux|en|...}} usage examples (clean modern usage)
    const uxRegex = /\{\{ux\|en\|([^|}]+)/g
    let match
    while ((match = uxRegex.exec(wikitext)) !== null) {
      const clean = match[1]
        .replace(/'''?/g, '')
        .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
        .replace(/<[^>]+>/g, '')
        .trim()
      if (isCleanModernSentence(clean)) {
        return clean
      }
    }

    // 2. Look for passage=... quotations (strictly filter out archaic citations!)
    const passageRegex = /passage=([^|}]+)/g
    const wordRe = new RegExp(`\\b${word}\\b`, 'i')
    while ((match = passageRegex.exec(wikitext)) !== null) {
      const rawPassage = match[1]
        .replace(/'''?/g, '')
        .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
        .replace(/<[^>]+>/g, '')
        .trim()

      const sentences = rawPassage.match(/[^.!?]+[.!?]+/g) || [rawPassage]
      for (const s of sentences) {
        const clean = s.trim()
        if (wordRe.test(clean) && isCleanModernSentence(clean)) {
          return clean
        }
      }
    }
    return null
  } catch {
    return null
  }
}

// ── Wikipedia Context Sentence Extractor ──────────────────────────────────────
async function fetchWikipediaSentence(word) {
  try {
    const q = String.fromCharCode(34) + word + String.fromCharCode(34)
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=3&format=json&origin=*`
    const searchRes = await fetchWithTimeout(searchUrl, 3500)
    if (!searchRes.ok) return null
    const searchData = await searchRes.json()
    const titles = (searchData?.query?.search || [])
      .map(x => x.title)
      .filter(t => t && !t.includes('(disambiguation)'))
      .slice(0, 3)

    if (titles.length === 0) return null

    const extUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exintro=1&titles=${encodeURIComponent(titles.join('|'))}&format=json&origin=*`
    const extRes = await fetchWithTimeout(extUrl, 4000)
    if (!extRes.ok) return null
    const extData = await extRes.json()
    const pages = Object.values(extData?.query?.pages || {})
    const wordRe = new RegExp(`\\b${word}\\b`, 'i')

    for (const p of pages) {
      const text = p.extract || ''
      const sentences = text.match(/[^.!?]+[.!?]+/g) || []
      for (const s of sentences) {
        const clean = s.replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim()
        if (wordRe.test(clean) && clean.length >= 25 && clean.length <= 210 && /^[A-Z]/.test(clean) && /[.!?]$/.test(clean)) {
          return clean
        }
      }
    }
    return null
  } catch {
    return null
  }
}

// ── Tatoeba Sentence Search (with CORS fallback) ──────────────────────────────
async function fetchTatoebaSentence(word, lemma = null) {
  const queries = [word]
  if (lemma && lemma !== word) queries.push(lemma)

  for (const q of queries) {
    const rawUrl = `https://tatoeba.org/en/api_v0/search?from=eng&query=${encodeURIComponent(q)}`
    const urls = [
      rawUrl,
      `https://corsproxy.io/?${encodeURIComponent(rawUrl)}`,
      `https://api.allorigins.win/raw?url=${encodeURIComponent(rawUrl)}`,
    ]

    for (const url of urls) {
      try {
        const res = await fetchWithTimeout(url, 3000)
        if (!res.ok) continue
        const data = await res.json()
        const results = data?.results || []
        const re = new RegExp(`\\b${q}\\b`, 'i')

        const cleanMatch = results.find(r => {
          const t = r.text?.trim() || ''
          return re.test(t) && t.length >= 15 && t.length <= 220 && /^[A-Z]/.test(t) && /[.!?]$/.test(t)
        }) || results.find(r => {
          const t = r.text?.trim() || ''
          return t.length >= 15 && t.length <= 220 && /^[A-Z]/.test(t) && /[.!?]$/.test(t)
        })

        if (cleanMatch?.text) return cleanMatch.text.trim()
      } catch {
        continue
      }
    }
  }
  return null
}

// ── MyMemory Translation Memory Example Sentence ──────────────────────────────
async function fetchMyMemorySentence(word, lemma = null) {
  const queries = [word]
  if (lemma && lemma !== word) queries.push(lemma)

  for (const q of queries) {
    try {
      const res = await fetchWithTimeout(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=en|tr`,
        3500
      )
      if (!res.ok) continue
      const data = await res.json()
      const matches = data?.matches || []
      const re = new RegExp(`\\b${q}\\b`, 'i')

      for (const m of matches) {
        const seg = m.segment?.trim()
        if (seg && re.test(seg) && seg.length >= 18 && seg.length <= 250 && /^[A-Z]/.test(seg) && /[.!?]$/.test(seg)) {
          return seg
        }
      }
    } catch {
      continue
    }
  }
  return null
}

// ── Simple Lemma Detection ────────────────────────────────────────────────────
function detectLemma(word) {
  if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y'
  if (word.endsWith('ves') && word.length > 4) return word.slice(0, -3) + 'f'
  if (word.endsWith('ses') || word.endsWith('zes') || word.endsWith('ches') || word.endsWith('shes') || word.endsWith('xes')) {
    return word.slice(0, -2)
  }
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) return word.slice(0, -1)
  if (word.endsWith('ed') && word.length > 4) {
    return word.endsWith('eed') ? word.slice(0, -1) : word.slice(0, -2)
  }
  if (word.endsWith('ing') && word.length > 5) return word.slice(0, -3)
  if (word.endsWith('er') && word.length > 4) return word.slice(0, -2)
  if (word.endsWith('est') && word.length > 5) return word.slice(0, -3)
  return null
}

// ── Dynamic Contextual Fallback Generator ──────────────────────────────────────
function generateFallbackSentence(word) {
  const templates = [
    `Daily practice makes it easy to remember the word "${word}".`,
    `Students often encounter the word "${word}" in English exams.`,
    `The teacher explained how to use "${word}" correctly in conversation.`,
    `Learning "${word}" in context helps you expand your vocabulary.`
  ]
  const sum = [...word].reduce((acc, c) => acc + c.charCodeAt(0), 0)
  return templates[Math.abs(sum) % templates.length]
}

// ── Universal Sentence Resolver ───────────────────────────────────────────────
async function resolveBestSentence(word, lemma = null, initialExample = null, tryAi = true) {
  // 1. Gemini AI (Highest quality, context-aware short sentence)
  if (tryAi) {
    const geminiKey = getGeminiApiKey()
    if (geminiKey) {
      const aiSentence = await fetchGeminiSentence(word, geminiKey)
      if (aiSentence) return aiSentence
    }
  }

  // 2. Initial example (from dictionary) if valid, modern and not a generic fallback
  if (initialExample && typeof initialExample === 'string' && isCleanModernSentence(initialExample)) {
    if (!initialExample.includes('is frequently used in academic and general contexts')) {
      return initialExample.trim()
    }
  }

  // 3. Wiktionary Wikitext usage examples
  const wiktUx = await fetchWiktionaryExample(word)
  if (wiktUx) return wiktUx

  // 4. Wikipedia real context sentences
  const wikiSentence = await fetchWikipediaSentence(word)
  if (wikiSentence) return wikiSentence

  // 5. Try lemma on Wiktionary / Wikipedia if word is inflected
  if (lemma && lemma !== word) {
    const lemmaWikt = await fetchWiktionaryExample(lemma)
    if (lemmaWikt) return lemmaWikt
    const lemmaWiki = await fetchWikipediaSentence(lemma)
    if (lemmaWiki) return lemmaWiki
  }

  // 6. Tatoeba & MyMemory
  const tat = await fetchTatoebaSentence(word, lemma)
  if (tat) return tat

  const mym = await fetchMyMemorySentence(word, lemma)
  if (mym) return mym

  // 7. Dynamic contextual fallback
  return generateFallbackSentence(word)
}

// ── Standalone Example Sentence Getter (for auto-healing / regenerating) ───────
export async function fetchExampleSentence(word) {
  const trimmed = word.trim().toLowerCase()

  // 1. Check Gemini first for instant custom generation
  const geminiKey = getGeminiApiKey()
  if (geminiKey) {
    const aiSentence = await fetchGeminiSentence(trimmed, geminiKey)
    if (aiSentence) return aiSentence
  }

  // 2. Check standard dictionary data
  const [wikt, dict] = await Promise.allSettled([
    fetchWiktionaryDefinition(trimmed),
    fetchDictionaryData(trimmed)
  ])

  const dictEx = dict.status === 'fulfilled' ? dict.value?.example_sentence : null
  const wiktEx = wikt.status === 'fulfilled' ? wikt.value?.example_sentence : null
  if (dictEx && dictEx.length >= 15) return dictEx
  if (wiktEx && wiktEx.length >= 15) return wiktEx

  // 3. Extract lemma
  const wiktDef = wikt.status === 'fulfilled' ? wikt.value?.definition : ''
  const formRegex = /\b(?:third-person|simple past|past participle|present participle|plural|comparative|superlative|indicative|inflection|form) of (?:the )?(?:verb )?(?:noun )?(?:adjective )?([a-zA-Z-]+)/i
  let lemma = null
  if (wiktDef && formRegex.test(wiktDef)) {
    const m = wiktDef.match(formRegex)
    if (m && m[1] && m[1].toLowerCase() !== trimmed) lemma = m[1].toLowerCase()
  }
  if (!lemma) lemma = detectLemma(trimmed)

  if (lemma && lemma !== trimmed) {
    const [lWikt, lDict] = await Promise.allSettled([
      fetchWiktionaryDefinition(lemma),
      fetchDictionaryData(lemma)
    ])
    const lDictEx = lDict.status === 'fulfilled' ? lDict.value?.example_sentence : null
    const lWiktEx = lWikt.status === 'fulfilled' ? lWikt.value?.example_sentence : null
    if (lDictEx && lDictEx.length >= 15) return lDictEx
    if (lWiktEx && lWiktEx.length >= 15) return lWiktEx
  }

  return await resolveBestSentence(trimmed, lemma, null)
}

function parseGeminiJson(raw) {
  if (!raw || typeof raw !== 'string') return null
  try {
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim()
    return JSON.parse(cleaned)
  } catch {
    const m = raw.match(/\{[\s\S]*\}/)
    if (m) {
      try { return JSON.parse(m[0]) } catch { return null }
    }
    return null
  }
}

// ── Bulk AI Enrichment (Synonyms + Word Family + Collocations in batches) ────
export async function fetchGeminiBulkEnrichment(wordsList = [], apiKey = null) {
  const key = (apiKey || getGeminiApiKey() || '').trim()
  if (!key || key.length < 8 || !Array.isArray(wordsList) || wordsList.length === 0) return {}

  const cleanWords = [...new Set(wordsList.map(w => String(w || '').trim()).filter(Boolean))].slice(0, 12)
  if (cleanWords.length === 0) return {}

  const prompt = `For each English word in the list below, reply strictly as a single compact JSON object mapping each exact input word (key) to an object with keys:
- "syn": array of 5 most commonly used, genuinely distinct English synonyms ordered strictly from most common to least common (no target word, no inflections, no antonyms).
- "family": array of 2 to 3 useful word-family derivatives [{"word":"...","pos":"isim|fiil|sıfat|zarf","tr":"..."}] (empty array if none).
- "collocations": array of 2 to 3 most common natural collocations/preposition patterns [{"phrase":"...","tr":"..."}].
Words: ${JSON.stringify(cleanWords)}`

  const raw = await callGeminiPrompt(prompt, key, {
    temperature: 0.1,
    maxOutputTokens: 6500,
    responseMimeType: 'application/json',
    timeoutMs: 25000
  })

  const parsed = parseGeminiJson(raw)
  if (!parsed || typeof parsed !== 'object') return {}

  const result = {}
  for (const orig of cleanWords) {
    const lowerKey = orig.toLowerCase()
    const entry = parsed[orig] ?? parsed[lowerKey] ?? parsed[Object.keys(parsed).find(k => k.toLowerCase() === lowerKey)]
    if (entry && typeof entry === 'object') {
      const syn = cleanSynonymsList(entry.syn ?? entry.synonyms, orig)
      const family = cleanWordFamilyList(entry.family)
      const collocations = cleanCollocationsList(entry.collocations)
      if (syn.length > 0 || family.length > 0 || collocations.length > 0) {
        result[lowerKey] = { syn, family, collocations }
        if (family.length > 0 || collocations.length > 0) {
          saveCachedWordInsights(orig, {
            ...(family.length > 0 ? { family } : {}),
            ...(collocations.length > 0 ? { collocations } : {}),
          })
        }
      }
    }
  }
  return result
}

// ── Bulk AI Synonyms Updater (Up to ~15-20 words per request) ─────────────────
export async function fetchGeminiBulkSynonyms(wordsList = [], apiKey = null) {
  const key = (apiKey || getGeminiApiKey() || '').trim()
  if (!key || key.length < 8 || !Array.isArray(wordsList) || wordsList.length === 0) return {}

  const cleanWords = [...new Set(wordsList.map(w => String(w || '').trim()).filter(Boolean))].slice(0, 20)
  if (cleanWords.length === 0) return {}

  const prompt = `For each English word in the list below, provide an array of its 5 most commonly used, genuinely distinct English synonyms ordered strictly from most common to least common.
Rules:
- Return strictly a single JSON object mapping each exact input word (key) to an array of up to 5 lowercase English synonym strings.
- Do NOT include the target word itself, simple inflections, antonyms, obscure archaic words, or explanations.
- Words: ${JSON.stringify(cleanWords)}`

  const raw = await callGeminiPrompt(prompt, key, {
    temperature: 0.1,
    maxOutputTokens: 2500,
    responseMimeType: 'application/json'
  })

  const parsed = parseGeminiJson(raw)
  if (!parsed || typeof parsed !== 'object') return {}

  const result = {}
  for (const orig of cleanWords) {
    const lowerKey = orig.toLowerCase()
    const rawVal = parsed[orig] ?? parsed[lowerKey] ?? parsed[Object.keys(parsed).find(k => k.toLowerCase() === lowerKey)]
    if (rawVal) {
      const cleaned = cleanSynonymsList(rawVal, orig)
      if (cleaned.length > 0) {
        result[lowerKey] = cleaned
      }
    }
  }
  return result
}

// ── Feature #3: AI Mini Story / Dialogue Generator from User's Vocabulary ─────
export async function fetchGeminiStory({ words = [], style = 'story', level = 'daily' } = {}, apiKey = null) {
  const key = (apiKey || getGeminiApiKey() || '').trim()
  if (!key || key.length < 8) return null

  const targets = (words || [])
    .map(w => (typeof w === 'string' ? w.trim() : w?.english_word?.trim()))
    .filter(Boolean)
    .slice(0, 10)
  if (targets.length === 0) return null

  const isDialogue = style === 'dialogue'
  const isAcademic = level === 'academic'

  const prompt = `Write a short, engaging, natural English ${isDialogue ? 'conversation dialogue between two people (Alex & Maya, ~110-150 words total)' : 'short story or mini-article (~100-140 words total)'} at a ${isAcademic ? 'YÖKDİL / B2-C1 academic yet clear' : 'B1-B2 everyday modern conversational'} level.
You MUST naturally weave in ALL of these target words (exact spelling preferred where grammatically natural): ${targets.join(', ')}.
Reply strictly in JSON with exact keys:
- "title": short catchy English title
- "englishText": the complete English ${isDialogue ? 'dialogue (each speaker line separated by newline)' : 'story'}
- "turkishText": natural, fluent Turkish translation of the entire ${isDialogue ? 'dialogue' : 'story'}
- "usedWords": array of the exact target words as they appear in englishText`

  const raw = await callGeminiPrompt(prompt, key, {
    temperature: 0.4,
    maxOutputTokens: 5000,
    responseMimeType: 'application/json',
    timeoutMs: 24000
  })

  const parsed = parseGeminiJson(raw)
  if (!parsed || !parsed.englishText) {
    throw new Error('Yapay zekâ servisi şu an yoğun veya yanıt zaman aşımına uğradı. Tekrar dener misin?')
  }

  return {
    title: parsed.title || 'AI Hikâye Pratiği',
    englishText: String(parsed.englishText).trim(),
    turkishText: String(parsed.turkishText || '').trim(),
    usedWords: Array.isArray(parsed.usedWords) ? parsed.usedWords : targets,
    targets,
  }
}

// ── On-demand Mnemonic Only (Lightweight when user clicks Hafıza İpucu) ─────
export async function fetchGeminiMnemonic(word, turkishTranslation = '', apiKey = null) {
  const cleanWord = String(word || '').trim().toLowerCase()
  if (!cleanWord) return ''

  const cached = getCachedWordInsights(cleanWord)
  if (cached?.mnemonic) return cached.mnemonic

  const key = (apiKey || getGeminiApiKey() || '').trim()
  if (!key || key.length < 8) return ''

  const prompt = `Write 1 short, clever, memorable Turkish mnemonic / association story (max 2 sentences) so a learner never forgets the English word "${word}"${turkishTranslation ? ` (Turkish: ${turkishTranslation})` : ''}. Return ONLY the Turkish mnemonic text, nothing else.`

  const raw = await callGeminiPrompt(prompt, key, { temperature: 0.35, maxOutputTokens: 300 })
  const mnemonic = String(raw || '').replace(/^["'`]+|["'`]+$/g, '').trim()
  if (mnemonic) {
    saveCachedWordInsights(cleanWord, { mnemonic })
  }
  return mnemonic
}

// ── Feature #4: Word Family + Collocations + Mnemonic (Cached in localStorage)
export async function fetchGeminiWordInsights(word, turkishTranslation = '', apiKey = null) {
  const cleanWord = String(word || '').trim().toLowerCase()
  if (!cleanWord) return null

  const cacheKey = `ydh_insights_v1_${cleanWord}`
  try {
    const cached = localStorage.getItem(cacheKey)
    if (cached) {
      const parsedCache = JSON.parse(cached)
      if (parsedCache && (parsedCache.family?.length || parsedCache.collocations?.length || parsedCache.mnemonic)) {
        return parsedCache
      }
    }
  } catch { }

  const key = (apiKey || getGeminiApiKey() || '').trim()
  if (!key || key.length < 8) return null

  const prompt = `Analyze the English word "${word}"${turkishTranslation ? ` (Turkish: ${turkishTranslation})` : ''} for a Turkish English learner (YÖKDİL/YDS + daily fluent English).
Reply strictly in JSON with exact keys:
- "family": array of 2 to 4 useful word-family derivatives with part of speech and short Turkish meaning, e.g. [{"word":"reluctance","pos":"isim","tr":"isteksizlik"}]. (Omit if none exist).
- "collocations": array of 3 most common natural collocations/preposition patterns used in real English/exams, e.g. [{"phrase":"reluctant to admit","tr":"itiraf etmeye isteksiz"}].
- "mnemonic": 1 short, memorable Turkish association/story trick (max 2 sentences) to never forget "${word}".`

  const raw = await callGeminiPrompt(prompt, key, {
    temperature: 0.2,
    maxOutputTokens: 3200,
    responseMimeType: 'application/json'
  })

  const parsed = parseGeminiJson(raw)
  if (!parsed) return null

  const normalized = {
    family: Array.isArray(parsed.family) ? parsed.family.slice(0, 5) : [],
    collocations: Array.isArray(parsed.collocations) ? parsed.collocations.slice(0, 4) : [],
    mnemonic: typeof parsed.mnemonic === 'string' ? parsed.mnemonic.trim() : '',
  }

  try {
    localStorage.setItem(cacheKey, JSON.stringify(normalized))
  } catch { }

  return normalized
}

// ── Feature #7: AI Sentence Production & Grammar/Naturalness Coach ──────────
export async function fetchGeminiSentenceFeedback(targetWord, userSentence, apiKey = null) {
  const key = (apiKey || getGeminiApiKey() || '').trim()
  if (!key || key.length < 8 || !userSentence?.trim()) return null

  const prompt = `An English learner tried to write a sentence using the target word "${targetWord}":
Sentence: "${userSentence.trim()}"

Evaluate it as a friendly, accurate English teacher speaking Turkish.
Reply strictly in JSON with exact keys:
- "score": integer 1 to 10 (grammar + naturalness + correct use of "${targetWord}")
- "isCorrect": boolean (true if grammatically sound & target word is used properly)
- "targetWordUsed": boolean (true if "${targetWord}" or its valid inflection appears properly)
- "feedbackTr": clear, helpful Turkish explanation (2-3 sentences: what is good and exact grammar/preposition/meaning mistakes if any)
- "correctedEn": clean corrected version of the learner's English sentence (keep original idea if possible)
- "nativeAlternativeEn": 1 even more natural native-sounding way to say the same thing`

  const raw = await callGeminiPrompt(prompt, key, {
    temperature: 0.15,
    maxOutputTokens: 3200,
    responseMimeType: 'application/json'
  })

  const parsed = parseGeminiJson(raw)
  if (!parsed) return null

  return {
    score: Math.min(10, Math.max(1, parseInt(parsed.score, 10) || 5)),
    isCorrect: Boolean(parsed.isCorrect),
    targetWordUsed: Boolean(parsed.targetWordUsed),
    feedbackTr: String(parsed.feedbackTr || '').trim(),
    correctedEn: String(parsed.correctedEn || '').trim(),
    nativeAlternativeEn: String(parsed.nativeAlternativeEn || '').trim(),
  }
}


