import { useState, useEffect, useRef } from 'react'
import { fetchWordData, getTranslationMode, setTranslationMode, fetchGeminiTranslation, fetchGeminiSynonyms, fetchTranslation } from '../lib/api'
import { playAudio } from '../lib/audio'
import { useWords } from '../hooks/useWords'
import { useDecks } from '../hooks/useDecks'
import { Toast, useToast } from '../components/Toast'

const EMPTY_FORM = {
  english_word: '',
  phonetic: '',
  definition: '',
  synonyms: [],
  word_family: [],
  collocations: [],
  turkish_translation: '',
  example_sentence: '',
  deck_id: '',
}

export default function AddWordPage() {
  const searchInputRef = useRef(null)
  const [searchWord, setSearchWord] = useState('')
  const [fetching, setFetching] = useState(false)
  const [preview, setPreview] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [apiErrors, setApiErrors] = useState([])
  const [saving, setSaving] = useState(false)
  const [translationMode, setTranslationModeState] = useState(getTranslationMode)
  const [switchingTrans, setSwitchingTrans] = useState(false)
  const [fetchingSyns, setFetchingSyns] = useState(false)
  const [backgroundTasks, setBackgroundTasks] = useState([])

  const { addWord } = useWords()
  const { decks, fetchDecks } = useDecks()
  const { toast, showToast, clearToast } = useToast()

  useEffect(() => {
    fetchDecks()
  }, [fetchDecks])

  function handleModeChange(mode) {
    setTranslationModeState(mode)
    setTranslationMode(mode)
  }

  // ── Fetch word data from APIs ──────────────────────────────────
  async function handleSearch(e) {
    e.preventDefault()
    const word = searchWord.trim()
    if (!word) return

    setFetching(true)
    setPreview(null)
    setApiErrors([])

    try {
      const result = await fetchWordData(word, null, { mode: translationMode })
      setPreview(result)
      setForm({
        english_word: result.english_word,
        phonetic: result.phonetic ?? '',
        definition: result.definition ?? '',
        synonyms: result.synonyms ?? [],
        word_family: result.word_family ?? [],
        collocations: result.collocations ?? [],
        turkish_translation: result.turkish_translation ?? '',
        example_sentence: result.example_sentence ?? '',
        deck_id: '',
      })
      setApiErrors(result.errors ?? [])
    } catch (err) {
      setApiErrors([err.message])
      // Still allow manual entry
      setPreview({ english_word: word, phonetic: '', definition: '', synonyms: [], turkish_translation: '' })
      setForm({ ...EMPTY_FORM, english_word: word })
    } finally {
      setFetching(false)
    }
  }

  // ── Direct / Background Quick-Add (No waiting, non-blocking) ──
  async function handleQuickAdd() {
    const word = searchWord.trim()
    if (!word) return

    // Immediately clear input and keep focus so user doesn't wait
    setSearchWord('')
    if (searchInputRef.current) {
      searchInputRef.current.focus()
    }

    const taskId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const newTask = {
      id: taskId,
      word,
      status: 'loading',
      errorMsg: null,
    }

    setBackgroundTasks(prev => [newTask, ...prev])
    showToast(`"${word}" arka planda ekleniyor... ⏳`, 'info')

    try {
      const result = await fetchWordData(word, null, { mode: translationMode })
      await addWord({
        english_word: result.english_word || word,
        phonetic: result.phonetic ?? '',
        definition: result.definition ?? '',
        synonyms: result.synonyms ?? [],
        word_family: result.word_family ?? [],
        collocations: result.collocations ?? [],
        turkish_translation: result.turkish_translation ?? '',
        example_sentence: result.example_sentence ?? '',
        deck_id: '',
      })

      setBackgroundTasks(prev =>
        prev.map(t => (t.id === taskId ? { ...t, status: 'success' } : t))
      )
      showToast(`"${word}" başarıyla kaydedildi! 🎉`, 'success')

      // Auto dismiss success badge after 5s
      setTimeout(() => {
        setBackgroundTasks(prev => prev.filter(t => t.id !== taskId))
      }, 5000)
    } catch (err) {
      setBackgroundTasks(prev =>
        prev.map(t => (t.id === taskId ? { ...t, status: 'error', errorMsg: err.message } : t))
      )
      showToast(err.message || `"${word}" kaydedilemedi!`, 'error')
    }
  }

  // ── Save word to Supabase ──────────────────────────────────────
  async function handleSave() {
    if (!form.english_word.trim()) return
    setSaving(true)
    try {
      await addWord({
        ...form,
        synonyms: typeof form.synonyms === 'string'
          ? form.synonyms.split(',').map(s => s.trim()).filter(Boolean)
          : form.synonyms,
      })
      showToast(`"${form.english_word}" kaydedildi! 🎉`, 'success')
      setPreview(null)
      setForm(EMPTY_FORM)
      setSearchWord('')
      setApiErrors([])
    } catch (err) {
      showToast(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  async function handleSwitchTranslation(targetMode) {
    const word = form.english_word.trim()
    if (!word || switchingTrans) return
    setSwitchingTrans(true)
    try {
      if (targetMode === 'ai') {
        const aiTrans = await fetchGeminiTranslation(word)
        if (aiTrans) {
          setForm(f => ({ ...f, turkish_translation: aiTrans }))
          showToast('✨ AI tarafından en sık kullanılan 4 anlam getirildi', 'success')
        } else {
          showToast('AI çevirisi alınamadı (Gemini API anahtarını kontrol edin)', 'error')
        }
      } else {
        const classicTrans = await fetchTranslation(word)
        if (classicTrans) {
          setForm(f => ({ ...f, turkish_translation: classicTrans }))
          showToast('⚡ Klasik sözlük çevirisi getirildi', 'success')
        } else {
          showToast('Klasik sözlük çevirisi bulunamadı', 'error')
        }
      }
    } catch (err) {
      showToast(err.message || 'Çeviri getirilemedi', 'error')
    } finally {
      setSwitchingTrans(false)
    }
  }

  async function handleRefreshAiSynonyms() {
    const word = form.english_word.trim()
    if (!word || fetchingSyns) return
    setFetchingSyns(true)
    try {
      const syns = await fetchGeminiSynonyms(word)
      if (syns && syns.length > 0) {
        setForm(f => ({ ...f, synonyms: syns }))
        showToast('✨ AI tarafından en yaygın eş anlamlılar getirildi', 'success')
      } else {
        showToast('AI eş anlamlıları alınamadı', 'error')
      }
    } catch (err) {
      showToast(err.message || 'Eş anlamlılar getirilemedi', 'error')
    } finally {
      setFetchingSyns(false)
    }
  }

  function handleDiscard() {
    setPreview(null)
    setForm(EMPTY_FORM)
    setSearchWord('')
    setApiErrors([])
  }

  const synonymsDisplay = Array.isArray(form.synonyms) ? form.synonyms.join(', ') : form.synonyms

  return (
    <div className="max-w-2xl mx-auto px-4 py-6">
      <Toast {...toast} onClose={clearToast} />

      {/* ── Header ── */}
      <div className="mb-4 animate-fade-up">
        <h2 className="text-2xl font-black text-white">Kelime Ekle</h2>
        <p className="text-slate-400 text-sm mt-1">İngilizce kelimeyi yaz, seçtiğin sistemle çevir ve kaydet</p>
      </div>

      {/* ── Translation Mode Selector ── */}
      <div className="mb-5 p-3.5 rounded-2xl bg-base-800/80 border border-white/[0.08] backdrop-blur-md animate-fade-up">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
            <span>⚙️</span> Çeviri & Kayıt Sistemi:
          </span>
          <span className="text-[11px] text-slate-400 font-medium">
            {translationMode === 'ai' ? '🤖 AI Destekli (4 Anlam)' : '⚡ Klasik Sözlük'}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => handleModeChange('ai')}
            className={`p-2.5 rounded-xl border text-left transition-all flex items-start gap-2.5 ${
              translationMode === 'ai'
                ? 'bg-gradient-to-r from-primary-600/30 to-indigo-600/30 border-primary-500/60 shadow-glow-primary text-white'
                : 'bg-base-900/40 border-white/5 text-slate-400 hover:text-slate-200 hover:bg-white/5'
            }`}
          >
            <span className="text-lg leading-none mt-0.5">✨</span>
            <div>
              <div className="text-xs font-bold">Yeni Sistem (AI)</div>
              <div className="text-[10px] opacity-80 leading-tight mt-0.5">En çok kullanılan 4 temel anlamı kaydeder</div>
            </div>
          </button>
          <button
            type="button"
            onClick={() => handleModeChange('classic')}
            className={`p-2.5 rounded-xl border text-left transition-all flex items-start gap-2.5 ${
              translationMode === 'classic'
                ? 'bg-gradient-to-r from-amber-600/25 to-orange-600/25 border-amber-500/60 shadow-glow-orange text-white'
                : 'bg-base-900/40 border-white/5 text-slate-400 hover:text-slate-200 hover:bg-white/5'
            }`}
          >
            <span className="text-lg leading-none mt-0.5">⚡</span>
            <div>
              <div className="text-xs font-bold">Eski Sistem (Sözlük)</div>
              <div className="text-[10px] opacity-80 leading-tight mt-0.5">Google Translate & standart sözlük çevirisi</div>
            </div>
          </button>
        </div>
      </div>

      {/* ── Search Box & Quick Add ── */}
      <form onSubmit={handleSearch} className="flex gap-2 sm:gap-3 mb-3 animate-fade-up">
        <input
          ref={searchInputRef}
          id="input-search-word"
          type="text"
          value={searchWord}
          onChange={e => setSearchWord(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.shiftKey || e.ctrlKey || e.altKey)) {
              e.preventDefault()
              handleQuickAdd()
            }
          }}
          className="input-base flex-1"
          placeholder="Kelime yaz (örn: ephemeral)..."
          disabled={fetching}
        />
        <button
          id="btn-search-word"
          type="submit"
          disabled={fetching || !searchWord.trim()}
          className="btn-primary shrink-0 px-4 flex items-center justify-center gap-1.5"
          title="Kelimeyi ara ve önizle / düzenle"
        >
          {fetching ? (
            <LoadingSpinner />
          ) : (
            <>
              <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
              </svg>
              <span className="hidden sm:inline font-semibold text-sm">Ara</span>
            </>
          )}
        </button>
        <button
          id="btn-quick-add"
          type="button"
          onClick={handleQuickAdd}
          disabled={!searchWord.trim()}
          className="px-4 py-2.5 rounded-xl font-bold text-sm bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white shadow-lg shadow-emerald-500/20 active:scale-95 transition-all flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
          title="Arka planda beklemeden direkt kaydet (Shift/Ctrl + Enter)"
        >
          <span className="text-base leading-none">⚡</span>
          <span className="font-bold text-xs sm:text-sm">Direkt Ekle</span>
        </button>
      </form>

      {/* ── Background Task Statuses ── */}
      {backgroundTasks.length > 0 && (
        <div className="mb-4 space-y-2 animate-fade-up">
          {backgroundTasks.map(task => (
            <div
              key={task.id}
              className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-sm backdrop-blur-md transition-all shadow-sm ${
                task.status === 'loading'
                  ? 'bg-primary-950/40 border-primary-500/30 text-primary-200'
                  : task.status === 'success'
                  ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-200'
                  : 'bg-rose-950/40 border-rose-500/30 text-rose-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {task.status === 'loading' && <LoadingSpinner size="sm" />}
                {task.status === 'success' && <span className="text-base leading-none">✅</span>}
                {task.status === 'error' && <span className="text-base leading-none">❌</span>}
                <span className="font-bold text-white capitalize truncate">{task.word}</span>
                <span className="text-xs opacity-80 truncate">
                  {task.status === 'loading' && 'Arka planda çevrilip ekleniyor...'}
                  {task.status === 'success' && 'Başarıyla kaydedildi! 🎉'}
                  {task.status === 'error' && (task.errorMsg || 'Kaydedilemedi')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setBackgroundTasks(prev => prev.filter(t => t.id !== task.id))}
                className="text-xs opacity-50 hover:opacity-100 p-1 ml-2 transition-opacity"
                title="Kapat"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {/* ── Loading State ── */}
      {fetching && (
        <div className="glass rounded-2xl p-8 text-center animate-fade-up">
          <LoadingSpinner size="lg" />
          <p className="text-slate-400 mt-3 text-sm animate-pulse-soft">API'lerden veri alınıyor...</p>
        </div>
      )}

      {/* ── API Warnings ── */}
      {!fetching && apiErrors.length > 0 && (
        <div className="mb-4 p-4 rounded-xl bg-hard/10 border border-hard/20 animate-fade-up">
          <p className="text-hard text-xs font-semibold mb-1">⚠ Bazı veriler alınamadı — lütfen manuel doldur:</p>
          {apiErrors.map((err, i) => (
            <p key={i} className="text-slate-400 text-xs">{err}</p>
          ))}
        </div>
      )}

      {/* ── Preview / Edit Card ── */}
      {preview && !fetching && (
        <div className="glass rounded-3xl p-6 shadow-card animate-card-appear space-y-5">
          {/* Word + phonetic header */}
          <div className="flex items-start justify-between">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="px-2 py-0.5 rounded-lg bg-primary-500/20 text-primary-300 text-xs font-semibold uppercase tracking-wider">
                  Preview
                </span>
              </div>
              <div className="flex items-center gap-3">
                <h3 className="text-3xl font-black text-white leading-tight">{form.english_word}</h3>
                <button
                  onClick={() => playAudio(form.english_word)}
                  className="text-primary-400 hover:text-primary-300 p-1.5 rounded-lg hover:bg-primary-500/20 transition-all shrink-0 active:scale-95"
                  title="Dinle"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6">
                    <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06ZM18.584 5.106a.75.75 0 0 1 1.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 0 1-1.06-1.06 8.25 8.25 0 0 0 0-11.668.75.75 0 0 1 0-1.06Z" />
                    <path d="M15.932 7.757a.75.75 0 0 1 1.061 0 4.5 4.5 0 0 1 0 6.364.75.75 0 0 1-1.06-1.06 3 3 0 0 0 0-4.243.75.75 0 0 1 0-1.061Z" />
                  </svg>
                </button>
              </div>
              {form.phonetic && (
                <p className="text-slate-400 text-sm mt-0.5 font-mono">{form.phonetic}</p>
              )}
            </div>
            <button
              id="btn-discard-preview"
              onClick={handleDiscard}
              className="text-slate-500 hover:text-slate-300 p-2 hover:bg-white/5 rounded-xl transition-colors"
              title="İptal"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          <div className="h-px bg-white/[0.06]" />

          {/* Editable fields */}
          <div className="space-y-4">
            <Field label="Eş Anlamlılar (AI En Yaygınlar · virgülle ayır)" id="field-synonyms">
              <div className="flex items-center gap-1.5 mb-2">
                <button
                  type="button"
                  disabled={fetchingSyns}
                  onClick={handleRefreshAiSynonyms}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 hover:bg-cyan-500/25 transition-all flex items-center gap-1 disabled:opacity-50"
                  title="Gemini AI ile en çok kullanılan farklı eş anlamlıları sırayla getir"
                >
                  <span>✨</span> {fetchingSyns ? 'Getiriliyor...' : 'AI (En Yaygın Eş Anlamlılar)'}
                </button>
              </div>
              <input
                id="input-synonyms"
                className="input-base border-cyan-500/30 text-cyan-200 font-semibold focus:border-cyan-400"
                value={synonymsDisplay}
                onChange={e => setForm(f => ({ ...f, synonyms: e.target.value.split(',').map(s => s.trim()).filter(Boolean) }))}
                placeholder="brief, fleeting, transient..."
              />
            </Field>

            <Field label="Türkçe Çeviri" id="field-translation">
              <div className="flex items-center gap-1.5 mb-2">
                <button
                  type="button"
                  disabled={switchingTrans}
                  onClick={() => handleSwitchTranslation('ai')}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-primary-500/15 text-primary-300 border border-primary-500/30 hover:bg-primary-500/25 transition-all flex items-center gap-1 disabled:opacity-50"
                  title="Gemini AI ile en yaygın 4 anlamı getir"
                >
                  <span>✨</span> AI (4 Anlam)
                </button>
                <button
                  type="button"
                  disabled={switchingTrans}
                  onClick={() => handleSwitchTranslation('classic')}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 transition-all flex items-center gap-1 disabled:opacity-50"
                  title="Klasik sözlük çevirisi getir"
                >
                  <span>⚡</span> Klasik Sözlük
                </button>
                {switchingTrans && (
                  <span className="text-[11px] text-slate-400 animate-pulse ml-1">Getiriliyor...</span>
                )}
              </div>
              <input
                id="input-translation"
                className="input-base text-primary-200 font-semibold"
                value={form.turkish_translation}
                onChange={e => setForm(f => ({ ...f, turkish_translation: e.target.value }))}
                placeholder="Türkçe karşılığı (örn: anlam1, anlam2, anlam3, anlam4)"
              />
            </Field>

            <Field label="Tanım / Definition" id="field-definition">
              <textarea
                id="input-definition"
                className="input-base resize-none min-h-[80px]"
                value={form.definition}
                onChange={e => setForm(f => ({ ...f, definition: e.target.value }))}
                placeholder="İngilizce tanım..."
              />
            </Field>

            <Field label="Örnek Cümle" id="field-example">
              <textarea
                id="input-example"
                className="input-base resize-none min-h-[60px]"
                value={form.example_sentence}
                onChange={e => setForm(f => ({ ...f, example_sentence: e.target.value }))}
                placeholder="She flashed a quick, ephemeral smile."
              />
            </Field>

            <Field label="Fonetik" id="field-phonetic">
              <input
                id="input-phonetic"
                className="input-base"
                value={form.phonetic}
                onChange={e => setForm(f => ({ ...f, phonetic: e.target.value }))}
                placeholder="/ɪˈfem.ər.əl/"
              />
            </Field>

            <Field label="Kategori / Liste" id="field-category">
              <select
                id="input-category"
                className="input-base cursor-pointer appearance-none"
                value={form.deck_id}
                onChange={e => setForm(f => ({ ...f, deck_id: e.target.value }))}
              >
                <option value="">Tüm Kelimeler (Genel)</option>
                {decks.map(d => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
          </div>

          {/* Actions */}
          <div className="flex gap-3 pt-2">
            <button
              id="btn-discard"
              onClick={handleDiscard}
              className="btn-ghost flex-1"
            >
              İptal
            </button>
            <button
              id="btn-save-word"
              onClick={handleSave}
              disabled={saving || !form.english_word.trim()}
              className="btn-primary flex-1"
            >
              {saving ? (
                <span className="flex items-center justify-center gap-2">
                  <LoadingSpinner size="sm" /> Kaydediliyor...
                </span>
              ) : (
                '💾 Kaydet'
              )}
            </button>
          </div>
        </div>
      )}

      {/* ── Empty State ── */}
      {!preview && !fetching && (
        <div className="text-center py-16 animate-fade-up">
          <div className="w-20 h-20 mx-auto mb-4 rounded-3xl bg-primary-500/10 border border-primary-500/20 flex items-center justify-center">
            <span className="text-4xl">🔍</span>
          </div>
          <p className="text-slate-400 font-medium">Bir kelime ara ve çevirisiyle kaydet</p>
          <p className="text-slate-600 text-sm mt-1">Ücretsiz API'ler otomatik çeviri + tanım getirir</p>
        </div>
      )}
    </div>
  )
}

function Field({ label, id, children }) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
        {label}
      </label>
      {children}
    </div>
  )
}

function LoadingSpinner({ size = 'md' }) {
  const sz = size === 'sm' ? 'w-4 h-4' : size === 'lg' ? 'w-8 h-8' : 'w-5 h-5'
  return (
    <svg className={`animate-spin ${sz} mx-auto`} xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  )
}
