import { useState, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { useAuthStore } from '../store/authStore'
import { sm2Update } from '../lib/spaced'
import { recordReviewLog } from '../lib/reviewHistory'
import { getWordVariations } from '../lib/lemmatizer'
import { saveCachedWordInsights } from '../lib/api'

/**
 * Hook for all word CRUD operations.
 */
export function useWords() {
  const userId = useAuthStore(s => s.user?.id ?? null)
  const [words, setWords] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  // ── Fetch all words for current user ──────────────────────────
  const fetchWords = useCallback(async () => {
    if (!userId) return
    setLoading(true)
    setError(null)
    try {
      const { data, error: err } = await supabase
        .from('words')
        .select('*, decks(name)')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })

      if (err) throw err
      setWords(data ?? [])
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [userId])

  // ── Insert a new word ─────────────────────────────────────────
  const addWord = useCallback(async (wordData) => {
    if (!userId) throw new Error('Not authenticated')

    // ── Duplicate / Root variation check (case-insensitive) ───────────────────────
    const inputWord = wordData.english_word.trim()
    const variations = getWordVariations(inputWord)
    const filterClauses = variations.slice(0, 30).map(v => `english_word.ilike.${v}`).join(',')

    const { data: existingList, error: checkErr } = await supabase
      .from('words')
      .select('id, english_word')
      .eq('user_id', userId)
      .or(filterClauses)
      .limit(1)

    if (checkErr) throw checkErr

    if (existingList && existingList.length > 0) {
      const existing = existingList[0]
      const isExact = existing.english_word.trim().toLowerCase() === inputWord.toLowerCase()
      if (isExact) {
        throw new Error(`"${existing.english_word}" zaten kütüphanende kayıtlı! 📚`)
      } else {
        throw new Error(`Bu kelimenin kök / çekim hali ("${existing.english_word}") zaten kütüphanende kayıtlı! 📚`)
      }
    }

    const wordFamily = Array.isArray(wordData.word_family) ? wordData.word_family : []
    const collocations = Array.isArray(wordData.collocations) ? wordData.collocations : []

    if (wordFamily.length > 0 || collocations.length > 0) {
      saveCachedWordInsights(wordData.english_word, {
        ...(wordFamily.length > 0 ? { family: wordFamily } : {}),
        ...(collocations.length > 0 ? { collocations } : {}),
      })
    }

    const basePayload = {
      user_id: userId,
      english_word: wordData.english_word.trim(),
      turkish_translation: wordData.turkish_translation ?? null,
      synonyms: wordData.synonyms ?? [],
      definition: wordData.definition ?? null,
      example_sentence: wordData.example_sentence ?? null,
      phonetic: wordData.phonetic ?? null,
      deck_id: wordData.deck_id || null,
      source_url: null, // reserved for Phase 2 extension
      difficulty: 'unrated',
    }

    let { data, error: err } = await supabase
      .from('words')
      .insert({
        ...basePayload,
        word_family: wordFamily,
        collocations,
      })
      .select()
      .single()

    // Fallback gracefully if user hasn't run ALTER TABLE for word_family/collocations yet
    if (err && /word_family|collocations|PGRST204|column/i.test(`${err.code || ''} ${err.message || ''}`)) {
      const retry = await supabase
        .from('words')
        .insert(basePayload)
        .select()
        .single()
      data = retry.data
      err = retry.error
    }

    if (err) throw err
    setWords(prev => [{ ...data, word_family: data.word_family ?? wordFamily, collocations: data.collocations ?? collocations }, ...prev])
    return data
  }, [userId])


  // ── Update a word (edit) ──────────────────────────────────────
  const updateWord = useCallback(async (id, updates) => {
    let { data, error: err } = await supabase
      .from('words')
      .update(updates)
      .eq('id', id)
      .select()
      .single()

    if (err && ('word_family' in updates || 'collocations' in updates) && /word_family|collocations|PGRST204|column/i.test(`${err.code || ''} ${err.message || ''}`)) {
      const { word_family: _wf, collocations: _col, ...safeUpdates } = updates
      if (Object.keys(safeUpdates).length > 0) {
        const retry = await supabase
          .from('words')
          .update(safeUpdates)
          .eq('id', id)
          .select()
          .single()
        data = retry.data
        err = retry.error
      } else {
        setWords(prev => prev.map(w => w.id === id ? { ...w, ...updates } : w))
        return updates
      }
    }

    if (err) throw err
    setWords(prev => prev.map(w => w.id === id ? { ...data, ...(updates.word_family && !data.word_family ? { word_family: updates.word_family } : {}), ...(updates.collocations && !data.collocations ? { collocations: updates.collocations } : {}) } : w))
    return data
  }, [])

  // ── Delete a word ─────────────────────────────────────────────
  const deleteWord = useCallback(async (id) => {
    const { error: err } = await supabase
      .from('words')
      .delete()
      .eq('id', id)

    if (err) throw err
    setWords(prev => prev.filter(w => w.id !== id))
  }, [])

  // ── Update difficulty + review metadata after flashcard review (SM-2) ─
  const updateAfterReview = useCallback(async (id, difficulty, word) => {
    const prevDiff = word?.difficulty || 'unrated'
    const updates = sm2Update(
      difficulty,
      word?.repetitions ?? 0,
      word?.ease_factor ?? 2.5,
      word?.interval_days ?? 1,
      word?.review_count ?? 0,
    )
    if (word) {
      recordReviewLog(userId, word, difficulty, prevDiff)
    }
    return updateWord(id, updates)
  }, [updateWord, userId])

  return {
    words,
    loading,
    error,
    fetchWords,
    addWord,
    updateWord,
    deleteWord,
    updateAfterReview,
  }
}
