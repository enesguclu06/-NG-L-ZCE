import { useState } from 'react'
import { playAudio } from '../../lib/audio'
import {
  fetchExampleSentence,
  fetchGeminiSynonyms,
  fetchGeminiWordInsights,
  fetchGeminiMnemonic,
  getCachedWordInsights,
} from '../../lib/api'
import { recordReviewLog } from '../../lib/reviewHistory'
import { PronunciationModal } from './PronunciationModal'

const DIFFICULTY_CONFIG = {
  unrated:  { label: 'Değerlendirilmemiş', cls: 'badge-unrated',  dot: '⬤' },
  easy:     { label: 'Kolay',              cls: 'badge-easy',     dot: '⬤' },
  medium:   { label: 'Orta',               cls: 'badge-medium',   dot: '⬤' },
  hard:     { label: 'Zor',                cls: 'badge-hard',     dot: '⬤' },
  mastered: { label: 'Ezberlendi',         cls: 'badge-mastered', dot: '🎓' },
}

/**
 * WordCard — displays a saved word in the Library view.
 * Supports edit mode (inline form) and delete confirmation.
 */
export function WordCard({ word, onDelete, onUpdate, decks = [] }) {
  const [showDelete, setShowDelete] = useState(false)
  const [showPronounce, setShowPronounce] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editForm, setEditForm] = useState({
    turkish_translation: word.turkish_translation ?? '',
    definition: word.definition ?? '',
    synonyms: (word.synonyms ?? []).join(', '),
    phonetic: word.phonetic ?? '',
    example_sentence: word.example_sentence ?? '',
    deck_id: word.deck_id ?? '',
  })
  const [saving, setSaving] = useState(false)
  const [fetchingExample, setFetchingExample] = useState(false)
  const [fetchingSynonyms, setFetchingSynonyms] = useState(false)
  const cachedInit = getCachedWordInsights(word.english_word)
  const autoFamily = (Array.isArray(word.word_family) && word.word_family.length > 0)
    ? word.word_family
    : (cachedInit?.family || [])
  const autoCollocations = (Array.isArray(word.collocations) && word.collocations.length > 0)
    ? word.collocations
    : (cachedInit?.collocations || [])

  const [showMnemonic, setShowMnemonic] = useState(false)
  const [loadingInsights, setLoadingInsights] = useState(false)
  const [insights, setInsights] = useState(() => cachedInit || null)

  const displayFamily = (insights?.family?.length > 0) ? insights.family : autoFamily
  const displayCollocations = (insights?.collocations?.length > 0) ? insights.collocations : autoCollocations
  const displayMnemonic = insights?.mnemonic || ''

  async function handleToggleMnemonic() {
    const next = !showMnemonic
    setShowMnemonic(next)
    if (next && !displayMnemonic && !loadingInsights) {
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

  async function handleAutoFetchSynonyms() {
    if (fetchingSynonyms) return
    setFetchingSynonyms(true)
    try {
      const syns = await fetchGeminiSynonyms(word.english_word)
      if (syns && syns.length > 0) {
        if (editing) {
          setEditForm(f => ({ ...f, synonyms: syns.join(', ') }))
        } else {
          await onUpdate(word.id, { synonyms: syns })
        }
      }
    } catch (e) {
      console.error(e)
    } finally {
      setFetchingSynonyms(false)
    }
  }

  async function handleAutoFetchExample() {
    if (fetchingExample) return
    setFetchingExample(true)
    try {
      const sentence = await fetchExampleSentence(word.english_word)
      if (sentence) {
        if (editing) {
          setEditForm(f => ({ ...f, example_sentence: sentence }))
        } else {
          await onUpdate(word.id, { example_sentence: sentence })
        }
      }
    } catch (e) {
      console.error(e)
    } finally {
      setFetchingExample(false)
    }
  }

  const diff = DIFFICULTY_CONFIG[word.difficulty] ?? DIFFICULTY_CONFIG.unrated

  const synonymsArr = Array.isArray(word.synonyms) ? word.synonyms : []
  const createdDate = new Date(word.created_at).toLocaleDateString('tr-TR', {
    day: 'numeric', month: 'short', year: 'numeric'
  })
  const lastReviewed = word.last_reviewed_at
    ? new Date(word.last_reviewed_at).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' })
    : null

  async function handleSaveEdit() {
    setSaving(true)
    try {
      await onUpdate(word.id, {
        turkish_translation: editForm.turkish_translation,
        definition: editForm.definition,
        synonyms: editForm.synonyms.split(',').map(s => s.trim()).filter(Boolean),
        phonetic: editForm.phonetic,
        example_sentence: editForm.example_sentence,
        deck_id: editForm.deck_id || null,
      })
      setEditing(false)
    } catch (e) {
      console.error(e)
    } finally {
      setSaving(false)
    }
  }

  async function handleQuickRate(newDiff) {
    try {
      const prevDiff = word.difficulty || 'unrated'
      const nowIso = new Date().toISOString()
      const updates = { difficulty: newDiff, last_reviewed_at: nowIso }
      if (newDiff === 'mastered') {
        const next = new Date()
        next.setDate(next.getDate() + 365)
        updates.next_review_at = next.toISOString()
        updates.interval_days = 365
      }
      await onUpdate(word.id, updates)
      recordReviewLog(word.user_id || null, word, newDiff, prevDiff)
    } catch (e) {
      console.error(e)
    }
  }

  return (
    <div className="group glass rounded-2xl p-4 shadow-card hover:shadow-card-hover transition-shadow duration-300 animate-card-appear relative">
      {/* ── Header row ── */}
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <h3 className="text-lg font-bold text-white truncate">{word.english_word}</h3>
            {word.phonetic && (
              <span className="text-slate-500 text-xs font-mono shrink-0">{word.phonetic}</span>
            )}
            <button 
              onClick={() => playAudio(word.english_word)}
              className="text-slate-400 hover:text-primary-300 p-1 rounded-md hover:bg-primary-500/10 transition-colors shrink-0"
              title="Dinle"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4">
                <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 0 0 1.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06ZM18.584 5.106a.75.75 0 0 1 1.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 0 1-1.06-1.06 8.25 8.25 0 0 0 0-11.668.75.75 0 0 1 0-1.06Z" />
                <path d="M15.932 7.757a.75.75 0 0 1 1.061 0 4.5 4.5 0 0 1 0 6.364.75.75 0 0 1-1.06-1.06 3 3 0 0 0 0-4.243.75.75 0 0 1 0-1.061Z" />
              </svg>
            </button>
            <button
              onClick={() => setShowPronounce(true)}
              className="text-slate-400 hover:text-amber-300 p-1 rounded-md hover:bg-amber-500/10 transition-colors shrink-0 text-xs flex items-center gap-1"
              title="Telaffuz Pratiği Yap (Konuşarak Test Et)"
            >
              <span>🎙️</span>
            </button>
          </div>
          <div className="flex gap-2">
            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold ${diff.cls}`}>
              <span className="text-[8px]">⬤</span> {diff.label}
            </span>
            {word.decks?.name && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-accent-500/15 text-accent-300 border border-accent-500/30">
                🏷️ {word.decks.name}
              </span>
            )}
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1 shrink-0">
          
          {/* Quick Rate */}
          <div className="flex opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity gap-1 mr-1">
            <button onClick={() => handleQuickRate('mastered')} className="w-6 h-6 flex items-center justify-center text-[10px] font-bold rounded bg-sky-500/10 text-sky-400 hover:bg-sky-500/20 transition-colors" title="Ezberledim (Çok Kolay)">E</button>
            <button onClick={() => handleQuickRate('easy')} className="w-6 h-6 flex items-center justify-center text-[10px] font-bold rounded bg-easy/10 text-easy hover:bg-easy/20 transition-colors" title="Kolay Yap">K</button>
            <button onClick={() => handleQuickRate('medium')} className="w-6 h-6 flex items-center justify-center text-[10px] font-bold rounded bg-medium/10 text-medium hover:bg-medium/20 transition-colors" title="Orta Yap">O</button>
            <button onClick={() => handleQuickRate('hard')} className="w-6 h-6 flex items-center justify-center text-[10px] font-bold rounded bg-hard/10 text-hard hover:bg-hard/20 transition-colors" title="Zor Yap">Z</button>
          </div>

          <button
            id={`btn-edit-${word.id}`}
            onClick={() => { setEditing(e => !e); setShowDelete(false) }}
            className="text-slate-500 hover:text-primary-300 p-1.5 rounded-lg hover:bg-primary-500/10 transition-colors"
            title="Düzenle"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" />
            </svg>
          </button>
          <button
            id={`btn-delete-${word.id}`}
            onClick={() => { setShowDelete(d => !d); setEditing(false) }}
            className="text-slate-500 hover:text-hard p-1.5 rounded-lg hover:bg-hard/10 transition-colors"
            title="Sil"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
            </svg>
          </button>
        </div>
      </div>

      {/* ── Delete Confirmation ── */}
      {showDelete && (
        <div className="mb-3 p-3 rounded-xl bg-hard/10 border border-hard/20 flex items-center justify-between gap-3 animate-fade-up">
          <span className="text-hard text-sm font-medium">Bu kelimeyi silmek istiyor musun?</span>
          <div className="flex gap-2">
            <button onClick={() => setShowDelete(false)} className="text-slate-400 hover:text-white text-sm px-3 py-1 rounded-lg hover:bg-white/5 transition-colors">
              İptal
            </button>
            <button
              id={`btn-confirm-delete-${word.id}`}
              onClick={() => { onDelete(word.id); setShowDelete(false) }}
              className="btn-danger text-sm py-1 px-3"
            >
              Sil
            </button>
          </div>
        </div>
      )}

      {/* ── Edit Form ── */}
      {editing ? (
        <div className="space-y-3 animate-fade-up">
          <input
            id={`edit-translation-${word.id}`}
            className="input-base text-sm"
            value={editForm.turkish_translation}
            onChange={e => setEditForm(f => ({ ...f, turkish_translation: e.target.value }))}
            placeholder="Türkçe çeviri"
          />
          <textarea
            id={`edit-definition-${word.id}`}
            className="input-base text-sm resize-none min-h-[64px]"
            value={editForm.definition}
            onChange={e => setEditForm(f => ({ ...f, definition: e.target.value }))}
            placeholder="Tanım"
          />
          <div className="relative">
            <textarea
              id={`edit-example-${word.id}`}
              className="input-base text-sm resize-none min-h-[52px] pr-28"
              value={editForm.example_sentence}
              onChange={e => setEditForm(f => ({ ...f, example_sentence: e.target.value }))}
              placeholder="Örnek Cümle"
            />
            <button
              type="button"
              onClick={handleAutoFetchExample}
              disabled={fetchingExample}
              className="absolute right-2 top-2 text-xs text-primary-400 hover:text-primary-300 bg-primary-500/10 hover:bg-primary-500/20 px-2 py-1 rounded border border-primary-500/20 transition-colors"
            >
              {fetchingExample ? '⏳ Aranıyor...' : '✨ Otomatik Getir'}
            </button>
          </div>
          <div className="relative">
            <input
              id={`edit-synonyms-${word.id}`}
              className="input-base text-sm pr-24"
              value={editForm.synonyms}
              onChange={e => setEditForm(f => ({ ...f, synonyms: e.target.value }))}
              placeholder="Eş anlamlılar (virgülle)"
            />
            <button
              type="button"
              onClick={handleAutoFetchSynonyms}
              disabled={fetchingSynonyms}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-cyan-300 hover:text-cyan-200 bg-cyan-500/15 hover:bg-cyan-500/25 px-2 py-1 rounded border border-cyan-500/30 transition-colors"
            >
              {fetchingSynonyms ? '⏳...' : '✨ AI Getir'}
            </button>
          </div>
          <select
            className="input-base text-sm cursor-pointer appearance-none"
            value={editForm.deck_id}
            onChange={e => setEditForm(f => ({ ...f, deck_id: e.target.value }))}
          >
            <option value="">Genel (Kategorisiz)</option>
            {decks.map(d => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
          <div className="flex gap-2">
            <button onClick={() => setEditing(false)} className="btn-ghost flex-1 py-2 text-sm">İptal</button>
            <button
              id={`btn-save-edit-${word.id}`}
              onClick={handleSaveEdit}
              disabled={saving}
              className="btn-primary flex-1 py-2 text-sm"
            >
              {saving ? 'Kaydediliyor...' : 'Kaydet'}
            </button>
          </div>
        </div>
      ) : (
        /* ── Word Details ── */
        <div className="space-y-2">
          {/* Synonyms — Prominent & Above Turkish Translation */}
          {synonymsArr.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
              {synonymsArr.slice(0, 6).map((syn, i) => (
                <span
                  key={i}
                  className="px-2.5 py-0.5 rounded-lg bg-cyan-500/15 text-cyan-300 text-sm sm:text-base font-bold border border-cyan-400/35"
                >
                  {syn}
                </span>
              ))}
              {synonymsArr.length > 6 && (
                <span className="px-2 py-0.5 rounded-lg bg-cyan-500/10 text-cyan-400/80 text-xs font-semibold border border-cyan-400/20">
                  +{synonymsArr.length - 6}
                </span>
              )}
            </div>
          )}
          {word.turkish_translation && (
            <p className="text-primary-300 font-bold text-base sm:text-lg">{word.turkish_translation}</p>
          )}
          {word.definition && (
            <p className="text-slate-400 text-sm leading-relaxed line-clamp-2">{word.definition}</p>
          )}
          {word.example_sentence ? (
            <p className="text-slate-300 italic text-sm border-l-2 border-white/10 pl-3 py-0.5 mt-2">
              "{word.example_sentence}"
            </p>
          ) : (
            <div className="pt-1">
              <button
                type="button"
                onClick={handleAutoFetchExample}
                disabled={fetchingExample}
                className="inline-flex items-center gap-1.5 text-xs text-primary-400 hover:text-primary-300 bg-primary-500/10 hover:bg-primary-500/20 border border-primary-500/25 px-2.5 py-1 rounded-md transition-all shadow-sm"
                title="Bu kelime için internetten örnek cümle bul ve karta kaydet"
              >
                {fetchingExample ? (
                  <span>⏳ Örnek cümle bulunuyor...</span>
                ) : (
                  <span>✨ Örnek Cümle Ekle</span>
                )}
              </button>
            </div>
          )}

          {/* Auto-saved Word Family & Collocations */}
          {(displayFamily.length > 0 || displayCollocations.length > 0) && (
            <div className="p-2.5 rounded-xl bg-base-900/65 border border-amber-500/20 space-y-1.5 text-xs">
              {displayFamily.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider mr-0.5">Türevler:</span>
                  {displayFamily.map((f, idx) => (
                    <span key={idx} className="px-2 py-0.5 rounded-md bg-amber-500/10 border border-amber-500/25 text-amber-200">
                      <b>{f.word}</b> {f.pos && <span className="opacity-70">({f.pos})</span>}{f.tr ? ` — ${f.tr}` : ''}
                    </span>
                  ))}
                </div>
              )}
              {displayCollocations.length > 0 && (
                <div className="space-y-0.5">
                  <span className="text-[10px] font-bold text-cyan-400 uppercase tracking-wider block">Kalıplar:</span>
                  {displayCollocations.map((c, idx) => (
                    <div key={idx} className="text-slate-200">
                      <span className="font-semibold text-cyan-300">• {c.phrase}</span>
                      {c.tr && <span className="text-slate-400"> → {c.tr}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* On-demand Mnemonic Button */}
          <div className="pt-1">
            <button
              type="button"
              onClick={handleToggleMnemonic}
              className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border transition-all ${
                showMnemonic
                  ? 'bg-primary-500/20 border-primary-400/50 text-primary-200 font-bold'
                  : 'bg-white/[0.04] border-white/10 text-primary-300/90 hover:bg-primary-500/10'
              }`}
            >
              <span>💡</span>
              <span>{showMnemonic ? 'Hafıza İpucunu Gizle' : `Hafıza İpucu${displayFamily.length === 0 && displayCollocations.length === 0 ? ' & Türevler' : ''}`}</span>
            </button>

            {showMnemonic && (
              <div className="mt-2 p-2.5 rounded-xl bg-primary-500/10 border border-primary-500/25 text-xs animate-fade-in">
                {loadingInsights ? (
                  <p className="text-primary-300 animate-pulse">💡 Hafıza ipucu hazırlanıyor...</p>
                ) : displayMnemonic ? (
                  <p className="text-primary-200 leading-relaxed">💡 {displayMnemonic}</p>
                ) : (
                  <p className="text-slate-400">Hafıza ipucu alınamadı.</p>
                )}
              </div>
            )}
          </div>

          {/* Footer stats */}
          <div className="flex items-center gap-3 pt-2 text-slate-600 text-xs border-t border-white/[0.04]">
            <span>{createdDate}</span>
            <span>·</span>
            <span>{word.review_count ?? 0} tekrar</span>
            {lastReviewed && (
              <>
                <span>·</span>
                <span>Son: {lastReviewed}</span>
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Pronunciation Practice Modal ── */}
      <PronunciationModal
        isOpen={showPronounce}
        onClose={() => setShowPronounce(false)}
        word={word}
      />
    </div>
  )
}
