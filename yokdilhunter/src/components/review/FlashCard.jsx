import { useState, useEffect } from 'react'
import { playAudio } from '../../lib/audio'
import {
  fetchExampleSentence,
  fetchGeminiSynonyms,
  fetchGeminiWordInsights,
  fetchGeminiMnemonic,
  fetchGeminiSentenceFeedback,
  getCachedWordInsights,
} from '../../lib/api'
import { PronunciationModal } from '../words/PronunciationModal'

/**
 * FlashCard — 3D flip card for review mode.
 *
 * Front: English word + phonetic + tap prompt
 * Back:  Synonyms (above Turkish) + Turkish translation + example + definition + difficulty buttons
 */
export function FlashCard({
  word,
  isFlipped,
  onFlip,
  onRate,
  onSkip,
  onUpdateWord,
  onDelete,
  autoSpeak = true,
  onToggleAutoSpeak,
}) {
  const [fetchingExample, setFetchingExample] = useState(false)
  const [fetchingSynonyms, setFetchingSynonyms] = useState(false)
  const [showPronounce, setShowPronounce] = useState(false)
  const [backExample, setBackExample] = useState(word?.example_sentence ?? '')
  const [backSynonyms, setBackSynonyms] = useState(Array.isArray(word?.synonyms) ? word.synonyms : [])

  // Word Family & Collocations: auto-loaded from DB or cache (mnemonic stays on-demand!)
  const cachedInit = getCachedWordInsights(word?.english_word)
  const autoFamily = (Array.isArray(word?.word_family) && word.word_family.length > 0)
    ? word.word_family
    : (cachedInit?.family || [])
  const autoCollocations = (Array.isArray(word?.collocations) && word.collocations.length > 0)
    ? word.collocations
    : (cachedInit?.collocations || [])

  // Feature #4: Mnemonic on demand (+ lazy-fill family/collocations for legacy words)
  const [showMnemonic, setShowMnemonic] = useState(false)
  const [loadingInsights, setLoadingInsights] = useState(false)
  const [insights, setInsights] = useState(() => cachedInit || null)

  // Feature #7: Sentence Production & AI Coach
  const [showCoach, setShowCoach] = useState(false)
  const [userSentence, setUserSentence] = useState('')
  const [checkingSentence, setCheckingSentence] = useState(false)
  const [coachFeedback, setCoachFeedback] = useState(null)

  // Otomatik ses çalma: Kart değiştiğinde (yeni kelimeye geçildiğinde) çalışır
  useEffect(() => {
    if (autoSpeak && word?.english_word) {
      // Küçük bir gecikmeyle kart geçiş animasyonuna uyumlu başlat
      const timer = setTimeout(() => {
        playAudio(word.english_word)
      }, 150)
      return () => clearTimeout(timer)
    }
  }, [word?.id, word?.english_word, autoSpeak])

  useEffect(() => {
    setBackExample(word?.example_sentence ?? '')
  }, [word?.id, word?.example_sentence])

  useEffect(() => {
    setBackSynonyms(Array.isArray(word?.synonyms) ? word.synonyms : [])
    setShowMnemonic(false)
    setInsights(getCachedWordInsights(word?.english_word) || null)
    setShowCoach(false)
    setUserSentence('')
    setCoachFeedback(null)
  }, [word?.id, word?.synonyms, word?.english_word])

  const displayFamily = (insights?.family?.length > 0) ? insights.family : autoFamily
  const displayCollocations = (insights?.collocations?.length > 0) ? insights.collocations : autoCollocations
  const displayMnemonic = insights?.mnemonic || ''

  async function handleToggleMnemonic(e) {
    e?.stopPropagation()
    const next = !showMnemonic
    setShowMnemonic(next)
    if (next && !displayMnemonic && !loadingInsights && word?.english_word) {
      setLoadingInsights(true)
      try {
        if (displayFamily.length > 0 || displayCollocations.length > 0) {
          const mnemonic = await fetchGeminiMnemonic(word.english_word, word.turkish_translation)
          setInsights(prev => ({ ...(prev || {}), family: displayFamily, collocations: displayCollocations, mnemonic }))
        } else {
          const data = await fetchGeminiWordInsights(word.english_word, word.turkish_translation)
          setInsights(data)
        }
      } finally {
        setLoadingInsights(false)
      }
    }
  }

  async function handleCheckSentence(e) {
    e?.preventDefault()
    e?.stopPropagation()
    if (!userSentence.trim() || checkingSentence || !word?.english_word) return
    setCheckingSentence(true)
    setCoachFeedback(null)
    try {
      const res = await fetchGeminiSentenceFeedback(word.english_word, userSentence)
      setCoachFeedback(res)
    } finally {
      setCheckingSentence(false)
    }
  }

  const synonymsArr = backSynonyms

  async function handleFetchSynonyms(e) {
    e?.stopPropagation()
    if (fetchingSynonyms || !word) return
    setFetchingSynonyms(true)
    try {
      const syns = await fetchGeminiSynonyms(word.english_word)
      if (syns && syns.length > 0) {
        setBackSynonyms(syns)
        if (onUpdateWord) {
          await onUpdateWord(word.id, { synonyms: syns })
        }
      }
    } catch (err) {
      console.error(err)
    } finally {
      setFetchingSynonyms(false)
    }
  }

  async function handleFetchExample(e) {
    e?.stopPropagation()
    if (fetchingExample || !word) return
    setFetchingExample(true)
    try {
      const sentence = await fetchExampleSentence(word.english_word)
      if (sentence) {
        setBackExample(sentence)
        if (onUpdateWord) {
          await onUpdateWord(word.id, { example_sentence: sentence })
        }
      }
    } catch (err) {
      console.error(err)
    } finally {
      setFetchingExample(false)
    }
  }

  return (
    <div
      className="flip-card w-full"
      style={{
        minHeight: 'min(460px, calc(100dvh - 190px))',
        height: 'calc(100dvh - 180px)',
        maxHeight: '760px',
      }}
      onClick={!isFlipped ? onFlip : undefined}
    >
      <div className={`flip-card-inner ${isFlipped ? 'flipped' : ''}`}>
        {/* ── Front ── */}
        <div className="flip-card-front glass flex flex-col items-center justify-center p-5 sm:p-8 cursor-pointer select-none group relative">
          {/* Subtle glow on hover */}
          <div className="absolute inset-0 rounded-[1.25rem] bg-primary-500/0 group-hover:bg-primary-500/[0.03] transition-colors duration-300 pointer-events-none" />

          {/* Action buttons (Top Right): Auto Speak Toggle & Delete */}
          <div className="absolute top-3 right-3 sm:top-4 sm:right-4 flex items-center gap-1.5 z-20">
            {onToggleAutoSpeak && (
              <button
                type="button"
                id="btn-toggle-auto-speak-front"
                onClick={(e) => {
                  e.stopPropagation()
                  onToggleAutoSpeak()
                }}
                className={`p-2 rounded-xl border transition-all ${
                  autoSpeak
                    ? 'text-primary-300 bg-primary-500/15 border-primary-500/30 hover:bg-primary-500/25 shadow-glow-primary'
                    : 'text-slate-400 bg-base-800/80 border-white/10 hover:text-slate-200 hover:bg-base-700'
                }`}
                title={autoSpeak ? 'Otomatik Ses: Açık (Kapatmak için tıkla)' : 'Otomatik Ses: Kapalı (Açmak için tıkla)'}
              >
                {autoSpeak ? (
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5">
                    <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06ZM18.584 5.106a.75.75 0 0 1 1.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 0 1-1.06-1.06 8.25 8.25 0 0 0 0-11.668.75.75 0 0 1 0-1.06Z" />
                    <path d="M15.932 7.757a.75.75 0 0 1 1.061 0 4.5 4.5 0 0 1 0 6.364.75.75 0 0 1-1.06-1.06 3 3 0 0 0 0-4.243.75.75 0 0 1 0-1.061Z" />
                  </svg>
                ) : (
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5 opacity-70">
                    <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06Z" />
                    <path d="M17.28 9.22a.75.75 0 1 0-1.06 1.06L18.44 12l-2.22 2.22a.75.75 0 1 0 1.06 1.06L19.5 13.06l2.22 2.22a.75.75 0 1 0 1.06-1.06L20.56 12l2.22-2.22a.75.75 0 1 0-1.06-1.06L19.5 10.94l-2.22-2.22Z" />
                  </svg>
                )}
              </button>
            )}

            {/* Delete Button (Front) */}
            {onDelete && (
              <button
                type="button"
                id="btn-delete-flashcard-front"
                onClick={(e) => {
                  e.stopPropagation()
                  onDelete()
                }}
                className="p-2 text-slate-500 hover:text-red-400 hover:bg-red-500/10 rounded-xl transition-all"
                title="Kelimeyi Sil"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                </svg>
              </button>
            )}
          </div>

          <div className="text-center relative z-10 w-full max-w-lg">
            {/* Word label */}
            <p className="text-slate-500 text-xs font-semibold uppercase tracking-widest mb-3">İngilizce</p>
            
            <div className="flex items-center justify-center gap-2 sm:gap-3 mb-3">
              <h2 className="text-3xl sm:text-5xl md:text-6xl font-black text-white leading-tight break-words hyphens-auto px-2">
                {word.english_word}
              </h2>
              <button
                onClick={(e) => { e.stopPropagation(); playAudio(word.english_word) }}
                className="text-primary-400 hover:text-primary-300 p-1.5 sm:p-2 rounded-full hover:bg-primary-500/20 transition-all shrink-0 active:scale-95"
                title="Dinle"
              >
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-7 h-7 sm:w-8 sm:h-8">
                  <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06ZM18.584 5.106a.75.75 0 0 1 1.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 0 1-1.06-1.06 8.25 8.25 0 0 0 0-11.668.75.75 0 0 1 0-1.06Z" />
                  <path d="M15.932 7.757a.75.75 0 0 1 1.061 0 4.5 4.5 0 0 1 0 6.364.75.75 0 0 1-1.06-1.06 3 3 0 0 0 0-4.243.75.75 0 0 1 0-1.061Z" />
                </svg>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setShowPronounce(true)
                }}
                className="text-amber-400 hover:text-amber-300 p-1.5 sm:p-2 rounded-full hover:bg-amber-500/20 transition-all shrink-0 active:scale-95"
                title="Sesli Telaffuz Modu (Konuşarak Test Et)"
              >
                <span className="text-xl sm:text-2xl">🎙️</span>
              </button>
            </div>

            {word.phonetic && (
              <p className="text-slate-400 font-mono text-lg mb-6">{word.phonetic}</p>
            )}

            {/* Example sentence on front - always uses active word's own sentence */}
            {word.example_sentence && (
              <p className="text-slate-300 italic text-base px-6 mb-6">
                "{word.example_sentence}"
              </p>
            )}

            {/* Tap hint + Space hint */}
            <div className="flex items-center justify-center gap-2 mt-8">
              <div className="w-8 h-1 rounded-full bg-primary-500/40" />
              <span className="text-slate-500 text-xs font-medium">Çeviriyi görmek için dokun</span>
              <div className="w-8 h-1 rounded-full bg-primary-500/40" />
            </div>
            <p className="text-slate-600 text-[11px] mt-2 text-center">
              <kbd className="px-1.5 py-0.5 rounded bg-base-700 border border-white/10 font-mono text-[10px]">Space</kbd> ile geç
            </p>
          </div>
        </div>

        {/* ── Back ── */}
        <div className={`flip-card-back glass flex flex-col p-4 sm:p-6 overflow-y-auto relative transition-opacity duration-200 ${isFlipped ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
          {/* Action buttons (Back - top right): Auto Speak Toggle & Delete */}
          <div className="absolute top-3 right-3 sm:top-4 sm:right-4 flex items-center gap-1.5 z-30">
            {onToggleAutoSpeak && (
              <button
                type="button"
                id="btn-toggle-auto-speak-back"
                onClick={(e) => {
                  e.stopPropagation()
                  onToggleAutoSpeak()
                }}
                className={`p-2 rounded-xl border transition-all ${
                  autoSpeak
                    ? 'text-primary-300 bg-primary-500/15 border-primary-500/30 hover:bg-primary-500/25 shadow-glow-primary'
                    : 'text-slate-400 bg-base-800/80 border-white/10 hover:text-slate-200 hover:bg-base-700'
                }`}
                title={autoSpeak ? 'Otomatik Ses: Açık (Kapatmak için tıkla)' : 'Otomatik Ses: Kapalı (Açmak için tıkla)'}
              >
                {autoSpeak ? (
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5">
                    <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06ZM18.584 5.106a.75.75 0 0 1 1.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 0 1-1.06-1.06 8.25 8.25 0 0 0 0-11.668.75.75 0 0 1 0-1.06Z" />
                    <path d="M15.932 7.757a.75.75 0 0 1 1.061 0 4.5 4.5 0 0 1 0 6.364.75.75 0 0 1-1.06-1.06 3 3 0 0 0 0-4.243.75.75 0 0 1 0-1.061Z" />
                  </svg>
                ) : (
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5 opacity-70">
                    <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06Z" />
                    <path d="M17.28 9.22a.75.75 0 1 0-1.06 1.06L18.44 12l-2.22 2.22a.75.75 0 1 0 1.06 1.06L19.5 13.06l2.22 2.22a.75.75 0 1 0 1.06-1.06L20.56 12l2.22-2.22a.75.75 0 1 0-1.06-1.06L19.5 10.94l-2.22-2.22Z" />
                  </svg>
                )}
              </button>
            )}

            {/* Delete Button (Back - top right) */}
            {onDelete && (
              <button
                type="button"
                id="btn-delete-flashcard-back"
                onClick={(e) => {
                  e.stopPropagation()
                  onDelete()
                }}
                className="p-2 text-slate-500 hover:text-red-400 hover:bg-red-500/10 rounded-xl transition-all"
                title="Kelimeyi Sil"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                </svg>
              </button>
            )}
          </div>
          {/* Word header — sticky at the top so English word NEVER disappears when scrolling */}
          <div className="sticky top-0 bg-base-800/95 backdrop-blur-md pb-2.5 pt-1 z-20 border-b border-white/[0.06] -mx-4 sm:-mx-6 px-4 sm:px-6 mb-3 text-center">
            <p className="text-slate-500 text-[10px] font-semibold uppercase tracking-widest mb-1">İngilizce</p>
            <div className="flex items-center justify-center gap-2">
              <h2 className="text-xl sm:text-3xl font-black text-white break-words">{word.english_word}</h2>
              <button
                onClick={(e) => { e.stopPropagation(); playAudio(word.english_word) }}
                className="text-primary-400 hover:text-primary-300 p-1.5 rounded-full hover:bg-primary-500/20 transition-all shrink-0 active:scale-95"
                title="Dinle"
              >
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5 sm:w-6 sm:h-6">
                  <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06ZM18.584 5.106a.75.75 0 0 1 1.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 0 1-1.06-1.06 8.25 8.25 0 0 0 0-11.668.75.75 0 0 1 0-1.06Z" />
                  <path d="M15.932 7.757a.75.75 0 0 1 1.061 0 4.5 4.5 0 0 1 0 6.364.75.75 0 0 1-1.06-1.06 3 3 0 0 0 0-4.243.75.75 0 0 1 0-1.061Z" />
                </svg>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setShowPronounce(true)
                }}
                className="text-amber-400 hover:text-amber-300 p-1.5 rounded-full hover:bg-amber-500/20 transition-all shrink-0 active:scale-95"
                title="Sesli Telaffuz Modu (Konuşarak Test Et)"
              >
                <span className="text-base sm:text-lg">🎙️</span>
              </button>
            </div>
            {word.phonetic && (
              <p className="text-slate-500 font-mono text-xs">{word.phonetic}</p>
            )}
          </div>

          {/* Synonyms — Prominent & Above Turkish Translation */}
          {synonymsArr.length > 0 ? (
            <div className="mb-3.5">
              <p className="text-xs font-semibold text-cyan-400 uppercase tracking-wider mb-1.5">Eş Anlamlılar</p>
              <div className="flex flex-wrap gap-2">
                {synonymsArr.slice(0, 6).map((syn, i) => (
                  <span
                    key={i}
                    className="px-3 py-1 rounded-xl bg-cyan-500/15 text-cyan-300 text-base sm:text-xl font-bold border border-cyan-400/35 shadow-sm"
                  >
                    {syn}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div className="mb-3">
              <p className="text-xs font-semibold text-cyan-400/80 uppercase tracking-wider mb-1">Eş Anlamlılar</p>
              <button
                type="button"
                onClick={handleFetchSynonyms}
                disabled={fetchingSynonyms}
                className="inline-flex items-center gap-1.5 text-xs text-cyan-300 hover:text-cyan-200 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 px-2.5 py-1 rounded-md transition-all shadow-sm"
              >
                {fetchingSynonyms ? '⏳ Eş anlamlılar getiriliyor...' : '✨ AI Eş Anlamlı Getir'}
              </button>
            </div>
          )}

          {/* Turkish translation */}
          {word.turkish_translation && (
            <div className="mb-3">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">Türkçe</p>
              <p className="text-primary-300 text-2xl font-bold">{word.turkish_translation}</p>
            </div>
          )}

          {/* Example Sentence */}
          {backExample ? (
            <div className="mb-3">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">Örnek</p>
              <p className="text-slate-300 text-sm italic leading-relaxed">"{backExample}"</p>
            </div>
          ) : (
            <div className="mb-3">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">Örnek</p>
              <button
                type="button"
                onClick={handleFetchExample}
                disabled={fetchingExample}
                className="inline-flex items-center gap-1.5 text-xs text-primary-400 hover:text-primary-300 bg-primary-500/10 hover:bg-primary-500/20 border border-primary-500/25 px-2.5 py-1 rounded-md transition-all shadow-sm"
              >
                {fetchingExample ? '⏳ Cümle aranıyor...' : '✨ Örnek Cümle Ekle'}
              </button>
            </div>
          )}

          {/* Definition */}
          {word.definition && (
            <div className="mb-3">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">Tanım</p>
              <p className="text-slate-300 text-sm leading-relaxed">{word.definition}</p>
            </div>
          )}

          {/* Auto-saved Word Family & Collocations */}
          {(displayFamily.length > 0 || displayCollocations.length > 0) && (
            <div className="mb-3 p-3 rounded-2xl bg-base-900/65 border border-amber-500/20 space-y-2 text-xs">
              {displayFamily.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold text-amber-400 uppercase tracking-wider mb-1">Kelime Ailesi (Türevler)</p>
                  <div className="flex flex-wrap gap-1.5">
                    {displayFamily.map((f, idx) => (
                      <span key={idx} className="px-2 py-0.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-200">
                        <b>{f.word}</b> {f.pos && <span className="opacity-70">({f.pos})</span>}{f.tr ? ` — ${f.tr}` : ''}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {displayCollocations.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold text-cyan-400 uppercase tracking-wider mb-1">Sık Kullanılan Kalıplar</p>
                  <div className="space-y-0.5">
                    {displayCollocations.map((c, idx) => (
                      <div key={idx} className="text-slate-200">
                        <span className="font-bold text-cyan-300">• {c.phrase}</span>
                        {c.tr && <span className="text-slate-400"> → {c.tr}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── Feature #4 (On-demand Mnemonic) & #7 (Sentence Coach) Toggles ── */}
          <div className="flex flex-wrap gap-2 mb-3" onClick={e => e.stopPropagation()}>
            <button
              type="button"
              onClick={handleToggleMnemonic}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 ${
                showMnemonic
                  ? 'bg-primary-500/20 border-primary-400/50 text-primary-200'
                  : 'bg-white/5 border-white/10 text-primary-300 hover:bg-primary-500/10'
              }`}
            >
              <span>💡</span>
              <span>Hafıza İpucu{displayFamily.length === 0 && displayCollocations.length === 0 ? ' & Türevler' : ''}</span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setShowCoach(c => !c)
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 ${
                showCoach
                  ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                  : 'bg-white/5 border-white/10 text-emerald-300 hover:bg-emerald-500/10'
              }`}
            >
              <span>✍️</span>
              <span>Cümle Kur & AI Kontrol</span>
            </button>
          </div>

          {/* Mnemonic On-Demand Panel */}
          {showMnemonic && (
            <div
              onClick={e => e.stopPropagation()}
              className="mb-3 p-3.5 rounded-2xl bg-primary-500/10 border border-primary-500/25 space-y-2 text-xs animate-fade-in"
            >
              {loadingInsights ? (
                <p className="text-primary-300 animate-pulse">💡 Hafıza ipucu hazırlanıyor...</p>
              ) : displayMnemonic ? (
                <div>
                  <p className="text-[10px] font-bold text-primary-300 uppercase tracking-wider mb-0.5">💡 Hafıza İpucu (Mnemonic)</p>
                  <p className="text-slate-200 leading-relaxed">{displayMnemonic}</p>
                </div>
              ) : (
                <p className="text-slate-400">Hafıza ipucu alınamadı, tekrar dene.</p>
              )}
            </div>
          )}

          {/* Feature #7 Panel */}
          {showCoach && (
            <div
              onClick={e => e.stopPropagation()}
              className="mb-3 p-3.5 rounded-2xl bg-base-900/80 border border-emerald-500/25 space-y-2.5 text-xs animate-fade-in"
            >
              <p className="text-[11px] font-bold text-emerald-300">
                ✍️ "{word.english_word}" kelimesiyle kendi İngilizce cümleni yaz:
              </p>
              <form onSubmit={handleCheckSentence} className="flex gap-2">
                <input
                  type="text"
                  value={userSentence}
                  onChange={e => setUserSentence(e.target.value)}
                  onKeyDown={e => e.stopPropagation()}
                  placeholder={`Örn: ... ${word.english_word} ...`}
                  className="input-base text-xs py-2 px-3 flex-1"
                />
                <button
                  type="submit"
                  disabled={checkingSentence || !userSentence.trim()}
                  className="px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 font-bold shrink-0 disabled:opacity-40"
                >
                  {checkingSentence ? '⏳...' : 'Kontrol Et'}
                </button>
              </form>

              {coachFeedback && (
                <div className="space-y-1.5 pt-1 border-t border-white/5">
                  <div className="flex items-center justify-between">
                    <span className={`font-black ${coachFeedback.isCorrect ? 'text-emerald-300' : 'text-amber-300'}`}>
                      {coachFeedback.isCorrect ? '✅ Doğru ve Doğal!' : '💡 Düzeltme Önerisi'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white/10 text-white font-bold text-[10px]">
                      Puan: {coachFeedback.score}/10
                    </span>
                  </div>
                  <p className="text-slate-200 leading-relaxed">{coachFeedback.feedbackTr}</p>
                  {coachFeedback.correctedEn && (
                    <div className="flex items-center justify-between gap-2 text-emerald-300 font-semibold">
                      <span>✓ "{coachFeedback.correctedEn}"</span>
                      <button
                        type="button"
                        onClick={() => playAudio(coachFeedback.correctedEn)}
                        className="text-xs px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10"
                        title="Dinle"
                      >
                        🔊
                      </button>
                    </div>
                  )}
                  {coachFeedback.nativeAlternativeEn && (
                    <div className="flex items-center justify-between gap-2 text-cyan-300 italic">
                      <span>✨ Native: "{coachFeedback.nativeAlternativeEn}"</span>
                      <button
                        type="button"
                        onClick={() => playAudio(coachFeedback.nativeAlternativeEn)}
                        className="text-xs px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10 not-italic"
                        title="Dinle"
                      >
                        🔊
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ── Difficulty Buttons + Skip ── */}
          <div className="mt-auto pt-4">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider text-center mb-2.5">
              Bu kelimeyi nasıl buldun?
            </p>
            <div className="grid grid-cols-4 gap-2 mb-2.5">
              <button
                id="btn-rate-hard"
                onClick={(e) => { e.stopPropagation(); onRate('hard') }}
                className="btn-hard text-xs sm:text-sm py-2.5 sm:py-3 flex flex-col items-center gap-0.5"
              >
                <span className="text-base sm:text-lg">😰</span>
                <span>Zor</span>
              </button>
              <button
                id="btn-rate-medium"
                onClick={(e) => { e.stopPropagation(); onRate('medium') }}
                className="btn-medium text-xs sm:text-sm py-2.5 sm:py-3 flex flex-col items-center gap-0.5"
              >
                <span className="text-base sm:text-lg">🤔</span>
                <span>Orta</span>
              </button>
              <button
                id="btn-rate-easy"
                onClick={(e) => { e.stopPropagation(); onRate('easy') }}
                className="btn-easy text-xs sm:text-sm py-2.5 sm:py-3 flex flex-col items-center gap-0.5"
              >
                <span className="text-base sm:text-lg">😊</span>
                <span>Kolay</span>
              </button>
              <button
                id="btn-rate-mastered"
                onClick={(e) => { e.stopPropagation(); onRate('mastered') }}
                className="btn-mastered text-xs sm:text-sm py-2.5 sm:py-3 flex flex-col items-center gap-0.5"
                title="Ezberledim (Anki'de tekrar sorulmaz)"
              >
                <span className="text-base sm:text-lg">🎓</span>
                <span>Ezberledim</span>
              </button>
            </div>
            {/* Skip & Delete button */}
            <div className="flex gap-2">
              <button
                id="btn-skip"
                onClick={(e) => { e.stopPropagation(); onSkip() }}
                className="flex-1 py-2.5 rounded-xl border border-white/[0.08] bg-base-800/80 text-slate-400 hover:text-white hover:border-white/20 text-xs font-semibold transition-all shadow-sm"
              >
                ⏭ Geç &nbsp;<span className="opacity-60 font-mono">Space</span>
              </button>
              {onDelete && (
                <button
                  type="button"
                  id="btn-delete-card-action"
                  onClick={(e) => { e.stopPropagation(); onDelete() }}
                  className="px-3.5 py-2.5 rounded-xl border border-red-500/20 bg-red-500/10 text-red-400 hover:text-red-300 hover:bg-red-500/20 text-xs font-semibold transition-all shadow-sm flex items-center justify-center gap-1.5"
                  title="Kelimeyi Sil"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                  </svg>
                  <span>Sil</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Pronunciation Practice Modal ── */}
      <PronunciationModal
        isOpen={showPronounce}
        onClose={() => setShowPronounce(false)}
        word={word}
      />
    </div>
  )
}
