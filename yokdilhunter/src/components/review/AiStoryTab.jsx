import { useState, useMemo, useEffect } from 'react'
import { fetchGeminiStory, fetchGeminiSentenceFeedback } from '../../lib/api'
import { playAudio } from '../../lib/audio'
import { getLocalDateString } from '../../lib/streak'

export function AiStoryTab({ words = [], decks = [] }) {
  const [poolMode, setPoolMode] = useState('recent') // 'recent' | 'easy' | 'medium' | 'hard' | 'random' | 'deck'
  const [selectedDeckId, setSelectedDeckId] = useState('')
  const [shuffleSeed, setShuffleSeed] = useState(0)
  const [style, setStyle] = useState('story') // 'story' | 'dialogue'
  const [level, setLevel] = useState('daily') // 'daily' | 'academic'
  const [loading, setLoading] = useState(false)
  const [story, setStory] = useState(null)
  const [showTurkish, setShowTurkish] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [speechRate, setSpeechRate] = useState(1.0)
  const [activeWordInfo, setActiveWordInfo] = useState(null)
  const [errorMsg, setErrorMsg] = useState(null)

  // Feature #7 mini sentence practice right inside story studio
  const [practiceWord, setPracticeWord] = useState('')
  const [practiceSentence, setPracticeSentence] = useState('')
  const [checkingSentence, setCheckingSentence] = useState(false)
  const [sentenceResult, setSentenceResult] = useState(null)

  // Stop speech synthesis on unmount
  useEffect(() => {
    return () => {
      try { window.speechSynthesis?.cancel() } catch {}
    }
  }, [])

  const diffCounts = useMemo(() => ({
    easy: words.filter(w => w.difficulty === 'easy').length,
    medium: words.filter(w => w.difficulty === 'medium').length,
    hard: words.filter(w => w.difficulty === 'hard').length,
  }), [words])

  const selectedWords = useMemo(() => {
    if (!words || words.length === 0) return []

    const pickUpToEight = (list) => {
      if (list.length <= 8) return list
      return [...list].sort(() => Math.random() - 0.5).slice(0, 8)
    }

    if (poolMode === 'recent') {
      const todayKey = getLocalDateString(new Date())
      const todayList = words.filter(w =>
        (w.created_at && getLocalDateString(w.created_at) === todayKey) ||
        (w.last_reviewed_at && getLocalDateString(w.last_reviewed_at) === todayKey)
      )
      const base = todayList.length >= 3 ? todayList : words
      return shuffleSeed > 0 ? pickUpToEight(base) : base.slice(0, 8)
    }

    if (poolMode === 'easy' || poolMode === 'medium' || poolMode === 'hard') {
      const filtered = words.filter(w => w.difficulty === poolMode)
      return pickUpToEight(filtered)
    }

    if (poolMode === 'deck' && selectedDeckId) {
      const deckWords = words.filter(w => w.deck_id === selectedDeckId)
      return pickUpToEight(deckWords)
    }

    // Random 8 words
    return pickUpToEight(words)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [words, poolMode, selectedDeckId, shuffleSeed])

  async function handleGenerateStory() {
    if (loading || selectedWords.length === 0) return
    stopSpeaking()
    setLoading(true)
    setErrorMsg(null)
    setActiveWordInfo(null)
    setSentenceResult(null)
    try {
      const res = await fetchGeminiStory({
        words: selectedWords,
        style,
        level,
      })
      if (!res) {
        setErrorMsg('Hikâye oluşturulamadı. Lütfen tekrar dene.')
      } else {
        setStory(res)
        setPracticeWord(selectedWords[0]?.english_word || '')
      }
    } catch (err) {
      setErrorMsg(err.message || 'Hikâye oluşturulurken hata oluştu.')
    } finally {
      setLoading(false)
    }
  }

  function stopSpeaking() {
    try {
      window.speechSynthesis?.cancel()
    } catch {}
    setSpeaking(false)
  }

  function toggleSpeakStory() {
    if (!story?.englishText) return
    if (speaking) {
      stopSpeaking()
      return
    }
    try {
      if (!window.speechSynthesis) return
      window.speechSynthesis.cancel()
      const utter = new SpeechSynthesisUtterance(story.englishText)
      utter.lang = 'en-US'
      utter.rate = speechRate
      utter.onend = () => setSpeaking(false)
      utter.onerror = () => setSpeaking(false)
      setSpeaking(true)
      window.speechSynthesis.speak(utter)
    } catch {
      setSpeaking(false)
    }
  }

  async function handleCheckSentence(e) {
    e.preventDefault()
    if (!practiceWord || !practiceSentence.trim() || checkingSentence) return
    setCheckingSentence(true)
    setSentenceResult(null)
    try {
      const feedback = await fetchGeminiSentenceFeedback(practiceWord, practiceSentence)
      setSentenceResult(feedback)
    } catch {
      setSentenceResult(null)
    } finally {
      setCheckingSentence(false)
    }
  }

  // Render English story text with interactive highlighted target words
  function renderHighlightedStory(text) {
    if (!text) return null
    const lookupList = selectedWords
    const terms = [...new Set([
      ...(story?.usedWords || []),
      ...lookupList.map(w => w.english_word),
    ])].filter(Boolean).sort((a, b) => b.length - a.length)

    if (terms.length === 0) return text

    const escaped = terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const regex = new RegExp(`\\b(${escaped.join('|')}[a-zA-Z]*)\\b`, 'gi')

    const parts = text.split(regex)
    return parts.map((part, idx) => {
      const lower = part.toLowerCase()
      const matchedWord =
        lookupList.find(w => w.english_word.toLowerCase() === lower) ||
        lookupList.find(w => {
          const base = w.english_word.toLowerCase()
          return base.length >= 3 && (lower.startsWith(base) || base.startsWith(lower))
        })
      const isHighlighted =
        Boolean(matchedWord) ||
        (story?.usedWords || []).some(u => u.toLowerCase() === lower)

      if (isHighlighted) {
        return (
          <button
            key={idx}
            type="button"
            onClick={() => {
              playAudio(part)
              setActiveWordInfo(matchedWord || { english_word: part, turkish_translation: '' })
              setPracticeWord(matchedWord?.english_word || part)
            }}
            className="inline-block px-1.5 py-0.5 mx-0.5 rounded-md bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 font-bold hover:bg-cyan-500/35 transition-colors cursor-pointer"
            title="Dinle ve anlamını gör"
          >
            {part}
          </button>
        )
      }
      return <span key={idx}>{part}</span>
    })
  }

  return (
    <div className="space-y-4 animate-fade-up">
      {/* Configuration Card */}
      <div className="bg-base-800 rounded-2xl p-4 sm:p-5 border border-cyan-500/20 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <span>📖</span> AI Mini Hikâye & Diyalog Stüdyosu
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Kendi kelimelerinle yapay zekâdan hikâye veya diyalog oluştur, sesli dinle ve pekiştir.
            </p>
          </div>
        </div>

        {/* Word Pool Selector */}
        <div>
          <label className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block mb-1.5">
            Kelime Havuzu
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {[
              { key: 'recent', label: '📅 Son / Bugün', activeCls: 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200' },
              { key: 'easy', label: `🟢 Kolay (${diffCounts.easy})`, activeCls: 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200' },
              { key: 'medium', label: `🟡 Orta (${diffCounts.medium})`, activeCls: 'bg-amber-500/20 border-amber-400/50 text-amber-200' },
              { key: 'hard', label: `🔴 Zor (${diffCounts.hard})`, activeCls: 'bg-rose-500/20 border-rose-400/50 text-rose-200' },
              { key: 'random', label: '🎲 Rastgele 8', activeCls: 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200' },
              { key: 'deck', label: '🏷️ Listedeki', activeCls: 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200' },
            ].map(opt => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  setPoolMode(opt.key)
                  setShuffleSeed(0)
                  if (opt.key === 'deck' && !selectedDeckId && decks.length > 0) {
                    setSelectedDeckId(decks[0].id)
                  }
                }}
                className={`py-2 px-2.5 rounded-xl text-xs font-bold border transition-all ${
                  poolMode === opt.key
                    ? opt.activeCls
                    : 'bg-base-900/60 border-white/5 text-slate-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {poolMode === 'deck' && (
            <select
              value={selectedDeckId}
              onChange={e => setSelectedDeckId(e.target.value)}
              className="input-base text-xs mt-2 py-2"
            >
              <option value="">Liste seç...</option>
              {decks.map(d => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          )}
        </div>

        {/* Format & Level */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block mb-1.5">
              Metin Türü
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setStyle('story')}
                className={`py-2 rounded-xl text-xs font-bold border transition-all ${
                  style === 'story' ? 'bg-primary-500/25 border-primary-400/50 text-primary-200' : 'bg-base-900/60 border-white/5 text-slate-400'
                }`}
              >
                📖 Hikâye
              </button>
              <button
                type="button"
                onClick={() => setStyle('dialogue')}
                className={`py-2 rounded-xl text-xs font-bold border transition-all ${
                  style === 'dialogue' ? 'bg-primary-500/25 border-primary-400/50 text-primary-200' : 'bg-base-900/60 border-white/5 text-slate-400'
                }`}
              >
                🎭 Diyalog
              </button>
            </div>
          </div>

          <div>
            <label className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block mb-1.5">
              Seviye
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setLevel('daily')}
                className={`py-2 rounded-xl text-xs font-bold border transition-all ${
                  level === 'daily' ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200' : 'bg-base-900/60 border-white/5 text-slate-400'
                }`}
              >
                💬 Günlük
              </button>
              <button
                type="button"
                onClick={() => setLevel('academic')}
                className={`py-2 rounded-xl text-xs font-bold border transition-all ${
                  level === 'academic' ? 'bg-amber-500/20 border-amber-400/50 text-amber-200' : 'bg-base-900/60 border-white/5 text-slate-400'
                }`}
              >
                🎓 YÖKDİL
              </button>
            </div>
          </div>
        </div>

        {/* Selected words preview chips */}
        {selectedWords.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {selectedWords.map(w => (
              <span
                key={w.id}
                className="px-2 py-0.5 rounded-lg bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 text-[11px] font-semibold"
              >
                {w.english_word}
              </span>
            ))}
            <button
              type="button"
              onClick={() => setShuffleSeed(s => s + 1)}
              className="px-2 py-0.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-[11px] font-semibold transition-colors"
              title="Bu havuzdan farklı kelimeler seç"
            >
              🔀 Farklı seç
            </button>
          </div>
        ) : (
          <p className="text-xs text-amber-300/90 bg-amber-500/10 border border-amber-500/25 rounded-xl px-3 py-2">
            Bu havuzda henüz kelime yok. Başka bir havuz seçebilirsin.
          </p>
        )}

        <button
          type="button"
          disabled={loading || selectedWords.length === 0}
          onClick={handleGenerateStory}
          className="w-full py-3 rounded-xl font-bold text-sm bg-gradient-to-r from-cyan-500 to-primary-500 hover:from-cyan-400 hover:to-primary-400 text-white shadow-lg shadow-cyan-500/20 transition-all disabled:opacity-40"
        >
          {loading ? '✨ Yapay Zekâ Hikâyeni Yazıyor...' : `✨ ${selectedWords.length} Kelimeyle Hikâye Oluştur`}
        </button>

        {errorMsg && (
          <p className="text-xs text-rose-400">{errorMsg}</p>
        )}
      </div>

      {/* Story Result */}
      {story && (
        <div className="glass rounded-2xl p-5 border border-white/10 space-y-4 animate-card-appear">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.06]">
            <h4 className="text-lg font-black text-white">{story.title}</h4>
            <div className="flex items-center gap-2">
              {/* Speed selector */}
              <select
                value={speechRate}
                onChange={e => setSpeechRate(parseFloat(e.target.value))}
                className="bg-base-900 border border-white/10 rounded-lg px-2 py-1 text-xs text-slate-300"
                title="Okuma hızı"
              >
                <option value="0.8">0.8x</option>
                <option value="1">1.0x</option>
                <option value="1.15">1.15x</option>
              </select>

              <button
                type="button"
                onClick={toggleSpeakStory}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition-all ${
                  speaking
                    ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                    : 'bg-primary-500/20 border-primary-500/40 text-primary-200 hover:bg-primary-500/30'
                }`}
              >
                <span>{speaking ? '⏹️' : '🔊'}</span>
                <span>{speaking ? 'Durdur' : 'Sesli Dinle'}</span>
              </button>
            </div>
          </div>

          {/* Interactive Word Info Popover Bar */}
          {activeWordInfo && (
            <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-between gap-2 animate-fade-in">
              <div className="text-xs">
                <span className="font-black text-cyan-300 mr-2">{activeWordInfo.english_word}</span>
                {Array.isArray(activeWordInfo.synonyms) && activeWordInfo.synonyms.length > 0 && (
                  <span className="text-cyan-200/80 mr-2">[{activeWordInfo.synonyms.slice(0, 3).join(', ')}]</span>
                )}
                {activeWordInfo.turkish_translation && (
                  <span className="text-primary-200 font-semibold">→ {activeWordInfo.turkish_translation}</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setActiveWordInfo(null)}
                className="text-slate-400 hover:text-white text-xs px-1"
              >
                ✕
              </button>
            </div>
          )}

          {/* English Text */}
          <div className="text-slate-100 text-sm sm:text-base leading-relaxed whitespace-pre-line font-medium">
            {renderHighlightedStory(story.englishText)}
          </div>

          <p className="text-[11px] text-slate-500">
            💡 Vurgulu mavi kelimelere tıklayarak telaffuzunu dinleyip anlamını görebilirsin.
          </p>

          {/* Turkish Translation Toggle */}
          <div>
            <button
              type="button"
              onClick={() => setShowTurkish(s => !s)}
              className="text-xs font-bold text-primary-300 hover:text-primary-200 bg-primary-500/10 hover:bg-primary-500/20 border border-primary-500/25 px-3 py-1.5 rounded-xl transition-all"
            >
              {showTurkish ? '🙈 Türkçe Çeviriyi Gizle' : '🇹🇷 Türkçe Çeviriyi Göster'}
            </button>
            {showTurkish && story.turkishText && (
              <div className="mt-3 p-3.5 rounded-xl bg-base-900/70 border border-white/5 text-slate-300 text-xs sm:text-sm leading-relaxed whitespace-pre-line animate-fade-in">
                {story.turkishText}
              </div>
            )}
          </div>

          {/* Mini Sentence Production inside Story Studio */}
          <div className="pt-3 border-t border-white/[0.06] space-y-2.5">
            <p className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
              <span>✍️</span> Şimdi Sıra Sende — Seçtiğin Bir Kelimeyle Cümle Kur
            </p>
            <form onSubmit={handleCheckSentence} className="flex flex-col sm:flex-row gap-2">
              <select
                value={practiceWord}
                onChange={e => setPracticeWord(e.target.value)}
                className="input-base text-xs py-2 sm:w-36"
              >
                {selectedWords.map(w => (
                  <option key={w.id} value={w.english_word}>{w.english_word}</option>
                ))}
              </select>
              <input
                type="text"
                value={practiceSentence}
                onChange={e => setPracticeSentence(e.target.value)}
                placeholder={`"${practiceWord}" ile İngilizce cümle yaz...`}
                className="input-base text-xs py-2 flex-1"
              />
              <button
                type="submit"
                disabled={checkingSentence || !practiceSentence.trim()}
                className="px-4 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 font-bold text-xs shrink-0 transition-all disabled:opacity-40"
              >
                {checkingSentence ? '⏳ Kontrol...' : '✨ Kontrol Et'}
              </button>
            </form>

            {sentenceResult && (
              <div className={`p-3.5 rounded-xl border text-xs space-y-1.5 animate-fade-in ${
                sentenceResult.isCorrect
                  ? 'bg-emerald-500/10 border-emerald-500/30'
                  : 'bg-amber-500/10 border-amber-500/30'
              }`}>
                <div className="flex items-center justify-between">
                  <span className="font-black text-white">
                    {sentenceResult.isCorrect ? '✅ Harika Cümle!' : '💡 Geliştirilebilir'}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white/10 text-white font-bold">
                    Puan: {sentenceResult.score}/10
                  </span>
                </div>
                <p className="text-slate-200 leading-relaxed">{sentenceResult.feedbackTr}</p>
                {sentenceResult.correctedEn && (
                  <p className="text-emerald-300 font-semibold">
                    ✓ Düzeltilmiş: "{sentenceResult.correctedEn}"
                  </p>
                )}
                {sentenceResult.nativeAlternativeEn && (
                  <p className="text-cyan-300 italic">
                    ✨ Doğal alternatif: "{sentenceResult.nativeAlternativeEn}"
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
