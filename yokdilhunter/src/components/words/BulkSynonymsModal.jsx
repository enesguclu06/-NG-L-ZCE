import { useState, useRef } from 'react'
import { supabase } from '../../lib/supabase'
import { fetchGeminiBulkEnrichment, getCachedWordInsights } from '../../lib/api'

export function BulkSynonymsModal({ isOpen, onClose, words = [], filteredWords = [], onRefresh }) {
  const [scope, setScope] = useState('all') // 'all' | 'missing' | 'filtered'
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0, updated: 0, currentBatch: [], phase: 'main' })
  const [doneSummary, setDoneSummary] = useState(null)
  const [errorMsg, setErrorMsg] = useState(null)
  const cancelRef = useRef(false)

  if (!isOpen) return null

  const needsEnrichment = (w) => {
    const hasSyn = Array.isArray(w.synonyms) && w.synonyms.length > 0
    const cached = getCachedWordInsights(w.english_word)
    const hasFam = (Array.isArray(w.word_family) && w.word_family.length > 0) || (cached?.family?.length > 0)
    const hasCol = (Array.isArray(w.collocations) && w.collocations.length > 0) || (cached?.collocations?.length > 0)
    return !hasSyn || !hasFam || !hasCol
  }

  const missingWords = words.filter(needsEnrichment)
  const targetList =
    scope === 'missing'
      ? missingWords
      : scope === 'filtered'
        ? filteredWords
        : words

  const sleep = (ms) => new Promise(r => setTimeout(r, ms))

  async function saveWordEnrichment(w, item) {
    const fullUpdates = {
      ...(item.syn?.length > 0 ? { synonyms: item.syn } : {}),
      ...(item.family?.length > 0 ? { word_family: item.family } : {}),
      ...(item.collocations?.length > 0 ? { collocations: item.collocations } : {}),
    }
    if (Object.keys(fullUpdates).length === 0) return false

    const { error } = await supabase
      .from('words')
      .update(fullUpdates)
      .eq('id', w.id)

    if (error && /word_family|collocations|PGRST204|column/i.test(`${error.code || ''} ${error.message || ''}`)) {
      // Fallback gracefully if DB hasn't added word_family/collocations columns yet
      // (localStorage insights cache is already updated inside fetchGeminiBulkEnrichment!)
      if (fullUpdates.synonyms) {
        const retry = await supabase
          .from('words')
          .update({ synonyms: fullUpdates.synonyms })
          .eq('id', w.id)
        return !retry.error
      }
      return true
    }
    return !error
  }

  async function runEnrichment(listToProcess) {
    if (running || !listToProcess || listToProcess.length === 0) return
    cancelRef.current = false
    setRunning(true)
    setDoneSummary(null)
    setErrorMsg(null)

    const total = listToProcess.length
    let done = 0
    let updated = 0
    const missedWords = []
    const BATCH_SIZE = 5

    setProgress({ done: 0, total, updated: 0, currentBatch: [], phase: 'main' })

    try {
      for (let i = 0; i < total; i += BATCH_SIZE) {
        if (cancelRef.current) break

        const batch = listToProcess.slice(i, i + BATCH_SIZE)
        const wordNames = batch.map(w => w.english_word)
        setProgress({ done, total, updated, currentBatch: wordNames, phase: 'main' })

        const enrichMap = await fetchGeminiBulkEnrichment(wordNames)

        const saveResults = await Promise.allSettled(
          batch.map(async (w) => {
            const item = enrichMap[(w.english_word || '').trim().toLowerCase()]
            if (!item) return { ok: false, word: w }
            const ok = await saveWordEnrichment(w, item)
            return { ok, word: w }
          })
        )

        for (const res of saveResults) {
          if (res.status === 'fulfilled' && res.value.ok) {
            updated++
          } else if (res.status === 'fulfilled') {
            missedWords.push(res.value.word)
          }
        }

        done += batch.length
        setProgress({ done, total, updated, currentBatch: [], phase: 'main' })

        if (i + BATCH_SIZE < total && !cancelRef.current) {
          await sleep(350)
        }
      }

      // Automatic retry pass in smaller batches for any missed/rate-limited words
      let finalFailed = []
      if (!cancelRef.current && missedWords.length > 0) {
        await sleep(1000)
        const RETRY_BATCH = 3
        let retryDone = 0
        for (let i = 0; i < missedWords.length; i += RETRY_BATCH) {
          if (cancelRef.current) {
            finalFailed.push(...missedWords.slice(i))
            break
          }

          const batch = missedWords.slice(i, i + RETRY_BATCH)
          const wordNames = batch.map(w => w.english_word)
          setProgress({
            done: retryDone,
            total: missedWords.length,
            updated,
            currentBatch: wordNames,
            phase: 'retry',
          })

          const enrichMap = await fetchGeminiBulkEnrichment(wordNames)
          const saveResults = await Promise.allSettled(
            batch.map(async (w) => {
              const item = enrichMap[(w.english_word || '').trim().toLowerCase()]
              if (!item) return { ok: false, word: w }
              const ok = await saveWordEnrichment(w, item)
              return { ok, word: w }
            })
          )

          for (const res of saveResults) {
            if (res.status === 'fulfilled' && res.value.ok) {
              updated++
            } else if (res.status === 'fulfilled') {
              finalFailed.push(res.value.word)
            }
          }

          retryDone += batch.length
          setProgress({
            done: retryDone,
            total: missedWords.length,
            updated,
            currentBatch: [],
            phase: 'retry',
          })

          if (i + RETRY_BATCH < missedWords.length && !cancelRef.current) {
            await sleep(500)
          }
        }
      } else if (cancelRef.current) {
        finalFailed = missedWords
      }

      if (onRefresh) await onRefresh()
      setDoneSummary({
        totalProcessed: total,
        updated,
        failedCount: finalFailed.length,
        failedWords: finalFailed,
        cancelled: cancelRef.current,
      })
    } catch (err) {
      setErrorMsg(err.message || 'Güncelleme sırasında bir hata oluştu.')
    } finally {
      setRunning(false)
    }
  }

  function handleStart() {
    runEnrichment(targetList)
  }

  function handleStop() {
    cancelRef.current = true
  }

  const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in"
      onClick={() => !running && onClose()}
    >
      <div
        className="w-full max-w-md bg-base-800 border border-cyan-500/30 rounded-3xl p-6 shadow-2xl relative overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="absolute -top-16 -right-16 w-44 h-44 bg-cyan-500/15 rounded-full blur-3xl pointer-events-none" />

        <div className="flex items-start justify-between gap-3 mb-4 relative">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[11px] font-bold mb-1.5">
              <span>✨</span> Yapay Zeka Toplu Zenginleştirme
            </div>
            <h3 className="text-lg font-black text-white">Kayıtlı Kelimeleri Güncelle</h3>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed">
              Mevcut kelimelerine en yaygın <b>eş anlamlıları</b>, <b>kelime ailesini (türevleri)</b> ve <b>sık kullanılan kalıpları</b> otomatik olarak ekler.
            </p>
          </div>
          {!running && (
            <button
              type="button"
              onClick={onClose}
              className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-white/5 transition-colors"
            >
              ✕
            </button>
          )}
        </div>

        {/* Scope Selector */}
        {!running && !doneSummary && (
          <div className="space-y-2 mb-5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Hangi kelimeler güncellensin?</p>
            <button
              type="button"
              onClick={() => setScope('all')}
              className={`w-full text-left p-3 rounded-xl border transition-all flex items-center justify-between ${
                scope === 'all'
                  ? 'bg-cyan-500/15 border-cyan-400/50 text-white'
                  : 'bg-base-900/60 border-white/5 text-slate-300 hover:border-white/15'
              }`}
            >
              <div>
                <p className="text-xs font-bold">Tüm Kütüphane (Önerilen)</p>
                <p className="text-[11px] text-slate-400">Eş anlamlı + Türevler + Kalıplar tümünü yeniler</p>
              </div>
              <span className="text-xs font-black text-cyan-300 bg-cyan-500/15 px-2 py-0.5 rounded-lg">
                {words.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setScope('missing')}
              className={`w-full text-left p-3 rounded-xl border transition-all flex items-center justify-between ${
                scope === 'missing'
                  ? 'bg-cyan-500/15 border-cyan-400/50 text-white'
                  : 'bg-base-900/60 border-white/5 text-slate-300 hover:border-white/15'
              }`}
            >
              <div>
                <p className="text-xs font-bold">Sadece Eksik Olanlar</p>
                <p className="text-[11px] text-slate-400">Eş anlam, türev veya kalıbı eksik kelimeler</p>
              </div>
              <span className="text-xs font-black text-cyan-300 bg-cyan-500/15 px-2 py-0.5 rounded-lg">
                {missingWords.length}
              </span>
            </button>

            {filteredWords.length > 0 && filteredWords.length < words.length && (
              <button
                type="button"
                onClick={() => setScope('filtered')}
                className={`w-full text-left p-3 rounded-xl border transition-all flex items-center justify-between ${
                  scope === 'filtered'
                    ? 'bg-cyan-500/15 border-cyan-400/50 text-white'
                    : 'bg-base-900/60 border-white/5 text-slate-300 hover:border-white/15'
                }`}
              >
                <div>
                  <p className="text-xs font-bold">Şu An Filtrelenen Liste</p>
                  <p className="text-[11px] text-slate-400">Kütüphanede seçili filtredeki kelimeler</p>
                </div>
                <span className="text-xs font-black text-cyan-300 bg-cyan-500/15 px-2 py-0.5 rounded-lg">
                  {filteredWords.length}
                </span>
              </button>
            )}
          </div>
        )}

        {/* Running Progress */}
        {running && (
          <div className="mb-5 p-4 rounded-2xl bg-base-900/80 border border-cyan-500/25 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-cyan-300 animate-pulse">
                {progress.phase === 'retry'
                  ? '🔄 Eksik kalan kelimeler tekrar deneniyor...'
                  : '✨ AI eş anlam, türev ve kalıpları işliyor...'}
              </span>
              <span className="font-mono text-white font-bold">
                {progress.done} / {progress.total} ({percent}%)
              </span>
            </div>
            <div className="h-2.5 w-full bg-base-700 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-400 to-primary-400 rounded-full transition-all duration-300"
                style={{ width: `${percent}%` }}
              />
            </div>
            {progress.currentBatch.length > 0 && (
              <p className="text-[11px] text-slate-400 truncate">
                İşleniyor: <span className="text-slate-200">{progress.currentBatch.slice(0, 6).join(', ')}...</span>
              </p>
            )}
            <p className="text-[11px] text-emerald-400 font-semibold">
              ✓ {progress.updated} kelime güncellendi
            </p>
          </div>
        )}

        {/* Done Summary */}
        {doneSummary && (
          <div className={`mb-5 p-4 rounded-2xl border text-center space-y-1.5 ${
            doneSummary.failedCount > 0 && !doneSummary.cancelled
              ? 'bg-amber-500/10 border-amber-500/30'
              : 'bg-emerald-500/10 border-emerald-500/30'
          }`}>
            <div className="text-3xl">
              {doneSummary.cancelled ? '⏸️' : doneSummary.failedCount > 0 ? '⚠️' : '🎉'}
            </div>
            <p className="text-sm font-black text-white">
              {doneSummary.cancelled
                ? 'Durduruldu'
                : doneSummary.failedCount > 0
                  ? 'Kısmen Tamamlandı'
                  : 'Zenginleştirme Tamamlandı!'}
            </p>
            <p className={`text-xs ${doneSummary.failedCount > 0 && !doneSummary.cancelled ? 'text-amber-200' : 'text-emerald-300'}`}>
              {doneSummary.totalProcessed} kelimeden <b>{doneSummary.updated}</b> tanesi eş anlam, kelime ailesi ve kalıplarla güncellendi.
            </p>
            {doneSummary.failedCount > 0 && !doneSummary.cancelled && (
              <p className="text-[11px] text-amber-300/90 pt-1">
                {doneSummary.failedCount} kelime işlenemedi ({doneSummary.failedWords.slice(0, 4).map(w => w.english_word).join(', ')}{doneSummary.failedCount > 4 ? '...' : ''}). Aşağıdan tekrar deneyebilirsin.
              </p>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
            ⚠ {errorMsg}
          </div>
        )}

        {/* Actions */}
        <div className="flex gap-2">
          {running ? (
            <button
              type="button"
              onClick={handleStop}
              className="w-full py-3 rounded-xl font-bold text-sm bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 transition-all"
            >
              ⏹ Durdur
            </button>
          ) : doneSummary ? (
            <>
              {doneSummary.failedCount > 0 && !doneSummary.cancelled && (
                <button
                  type="button"
                  onClick={() => runEnrichment(doneSummary.failedWords)}
                  className="flex-1 py-3 px-4 rounded-xl font-bold text-sm bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 transition-all"
                >
                  🔄 Kalan {doneSummary.failedCount} Kelimeyi Dene
                </button>
              )}
              <button
                type="button"
                onClick={() => { setDoneSummary(null); onClose() }}
                className={`${doneSummary.failedCount > 0 && !doneSummary.cancelled ? 'px-5' : 'w-full'} py-3 rounded-xl font-bold text-sm bg-gradient-to-r from-cyan-500 to-primary-500 text-white shadow-lg transition-all`}
              >
                {doneSummary.failedCount > 0 && !doneSummary.cancelled ? 'Kapat' : 'Harika, Kapat'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="btn-ghost px-4 py-3 text-xs"
              >
                İptal
              </button>
              <button
                type="button"
                disabled={targetList.length === 0}
                onClick={handleStart}
                className="flex-1 py-3 px-4 rounded-xl font-bold text-sm bg-gradient-to-r from-cyan-500 to-primary-500 hover:from-cyan-400 hover:to-primary-400 text-white shadow-lg shadow-cyan-500/20 transition-all disabled:opacity-40"
              >
                ✨ {targetList.length} Kelimeyi Zenginleştir
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
