'use client'

import { useState, useEffect, useRef } from 'react'
import {
  Camera, ImagePlus, MapPin, Save, ArrowLeft, Plus, X, CheckCircle, Loader2, Trash2,
  Pencil, FolderOpen, AlertTriangle, ClipboardList, Phone, RefreshCw, Search, Receipt, MessageSquare, Navigation, CalendarClock, Lock, Send, FileSignature, Printer, Store,
} from 'lucide-react'
import { SERVICES } from '@/lib/constants'
import {
  saveFieldNote, getFieldNotes, getReferrals, deleteFieldNote, newFieldNoteId, uploadFieldPhoto, deleteFieldPhoto, updateFieldNote,
  type FieldNoteRecord, type EstimateStatus,
} from '@/lib/firebase-auth'
import { adminFetch } from '@/lib/admin-api'
import { shrinkPhoto } from '@/lib/shrink-photo'
import { emailKey, phoneKey } from '@/lib/client-keys'
import { useToast } from './Toast'
import { SendSummary, MoneyInput } from './SendSummary'
import { usd, TAX_NOTE } from '@/lib/payment-plan'
import { ConfirmDialog, useUnsavedWarning } from './DocumentGuards'
import { PdfDialog, type ReadyPdf } from './PdfDialog'
import { TextToClientButton } from './TextToClientButton'

const emptyForm = {
  projectName: '', clientName: '', clientPhone: '', clientEmail: '', address: '', serviceType: '',
  notes: '', measurements: '', materialsNeeded: '', nextSteps: '', followUpDate: '',
  estimatedAmount: 0, // dollars, before tax
  walkin: false, // walk-in / in-person: printed and signed on paper, not emailed
}
type Form = typeof emptyForm
/** older estimates stored the price as text */
const amountOf = (n: { estimatedAmount?: number; estimatedCost?: string }) => {
  if (n.estimatedAmount) return n.estimatedAmount
  const nums = (n.estimatedCost || '').match(/\d[\d,]*(\.\d+)?/g) || []
  return nums.length === 1 ? Math.round(Number(nums[0].replace(/,/g, '')) * 100) / 100 : 0
}

// ── Status of an estimate ────────────────────
const STATUS: Record<EstimateStatus, { label: string; hint: string; chip: string }> = {
  new:       { label: 'New',       hint: 'Just created at the visit',               chip: 'bg-blue-800 text-white border-blue-300' },
  quoted:    { label: 'Price given', hint: 'You told the client the price',         chip: 'bg-indigo-800 text-white border-indigo-300' },
  accepted:  { label: 'Accepted',  hint: 'The client said yes',                     chip: 'bg-green-800 text-white border-green-300' },
  contracted: { label: 'In contract', hint: 'The contract is signed',               chip: 'bg-emerald-800 text-white border-emerald-300' },
  invoiced:  { label: 'In contract', hint: 'The contract is signed',                chip: 'bg-emerald-800 text-white border-emerald-300' },
  declined:  { label: 'Declined',  hint: 'The client said no, for now',             chip: 'bg-orange-800 text-white border-orange-300' },
  reopened:  { label: 'Reopened',  hint: 'The client said no, then came back',      chip: 'bg-amber-800 text-white border-amber-300' },
  discarded: { label: 'Discarded', hint: 'Closed for good',                         chip: 'bg-slate-700 text-white border-slate-400/40' },
}
/** What each status can change to by hand. "Invoiced" is set by creating the invoice. */
const NEXT: Record<EstimateStatus, EstimateStatus[]> = {
  new: ['quoted', 'accepted', 'declined', 'discarded'],
  quoted: ['accepted', 'declined', 'discarded'],
  accepted: ['quoted', 'declined', 'discarded'],
  reopened: ['quoted', 'accepted', 'declined', 'discarded'],
  declined: ['reopened', 'discarded'],
  contracted: [],
  invoiced: [],
  discarded: [],
}
const OPEN: EstimateStatus[] = ['new', 'quoted', 'accepted', 'reopened']
const statusOf = (n: FieldNoteRecord): EstimateStatus => (n.status in STATUS ? (n.status as EstimateStatus) : 'new')
const today = () => new Date().toISOString().split('T')[0]
/** YYYY-MM-DD in the device's own time zone, `days` and `years` from now (for the follow-up picker) */
const localDay = (days: number, years = 0) => {
  const d = new Date(); d.setFullYear(d.getFullYear() + years); d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const shortDay = (d?: string) => (d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '')

/** A photo in the editor: already saved (url) or new from the camera (blob) */
interface Photo { key: string; preview: string; url?: string; path?: string; blob?: Blob }

const formatDate = (t: any) => {
  if (!t) return ''
  const d = t.toDate ? t.toDate() : new Date(t)
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/** The Estimates screens: all, drafts (not sent yet), sent (the client can see it), or straight into a new one */
export function EstimatesScreen({ initialView = 'all', startWithNew = false }: { initialView?: 'all' | 'drafts' | 'sent'; startWithNew?: boolean }) {
  const [notes, setNotes] = useState<FieldNoteRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [editing, setEditing] = useState<FieldNoteRecord | 'new' | null>(null)
  const [form, setForm] = useState<Form>(emptyForm)
  const [photos, setPhotos] = useState<Photo[]>([])
  const [removedPaths, setRemovedPaths] = useState<string[]>([])
  const [progress, setProgress] = useState('') // non-empty while saving
  const toast = useToast()
  const [sharing, setSharing] = useState('')
  const [toShare, setToShare] = useState<FieldNoteRecord | null>(null)
  // referrals on file, to tell Carlos when a new client was referred by someone
  const [referrals, setReferrals] = useState<any[]>([])
  const [retrying, setRetrying] = useState(false)
  const [toDelete, setToDelete] = useState<FieldNoteRecord | null>(null)
  const [toDiscard, setToDiscard] = useState<FieldNoteRecord | null>(null)
  const [pdf, setPdf] = useState<ReadyPdf | null>(null)
  const [printing, setPrinting] = useState('')
  const [filter, setFilter] = useState<'open' | 'all' | EstimateStatus>('open')
  const [search, setSearch] = useState('')
  const view = initialView
  const [isMobile, setIsMobile] = useState(false)
  const cameraRef = useRef<HTMLInputElement>(null)
  const libraryRef = useRef<HTMLInputElement>(null)
  const markSaved = useUnsavedWarning({ ...form, photoKeys: photos.map(p => p.key).join(',') }, !!editing)

  const loadNotes = async () => {
    setLoading(true); setLoadError('')
    try { setNotes((await getFieldNotes()).filter(n => !n.archived)) } catch (err) {
      console.error(err)
      setLoadError(err instanceof Error ? err.message : String(err))
    }
    setLoading(false)
  }
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (view !== 'all') setFilter('all')
    // a phone or tablet has a camera worth offering; a computer only chooses files
    setIsMobile(/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && window.matchMedia('(pointer: coarse)').matches))
    getReferrals().then(setReferrals).catch(() => {})
    getFieldNotes().then(allRaw => {
      const all = allRaw.filter(n => !n.archived)
      setNotes(all); setLoading(false)
      const open = params.get('open')
      const found = open && all.find(n => n.id === open)
      if (found && found.status !== 'discarded') startEdit(found)
      else if (startWithNew || params.get('new')) startNew()
    }).catch(err => { setLoadError(err instanceof Error ? err.message : String(err)); setLoading(false) })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (field: keyof Form, value: string | number | boolean) => setForm(prev => ({ ...prev, [field]: value }))

  const startNew = () => { markSaved(); setForm(emptyForm); setPhotos([]); setRemovedPaths([]); setEditing('new') }
  const startEdit = (n: FieldNoteRecord) => {
    markSaved()
    setForm({
      projectName: n.projectName || '', clientName: n.clientName || '', clientPhone: n.clientPhone || '',
      clientEmail: n.clientEmail || '', address: n.address || '', serviceType: n.serviceType || '',
      notes: n.notes || '', measurements: n.measurements || '', materialsNeeded: n.materialsNeeded || '',
      estimatedAmount: amountOf(n), nextSteps: n.nextSteps || '', followUpDate: n.followUpDate || '',
      walkin: !!n.walkin,
    })
    setPhotos((n.photos || []).map((url, i) => ({ key: `saved-${i}`, preview: url, url, path: n.photoPaths?.[i] })))
    setRemovedPaths([]); setEditing(n)
  }

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return
    for (const file of Array.from(files)) {
      try {
        const blob = await shrinkPhoto(file)
        setPhotos(prev => [...prev, { key: `new-${Date.now()}-${Math.random()}`, preview: URL.createObjectURL(blob), blob }])
      } catch (err) {
        alert(err instanceof Error ? err.message : 'This photo could not be added.')
      }
    }
  }
  const removePhoto = (p: Photo) => {
    setPhotos(prev => prev.filter(x => x.key !== p.key))
    if (p.path) setRemovedPaths(prev => [...prev, p.path!])
  }

  /** Emails the client their private link and shows this estimate on their page */
  const shareWithClient = async (n: FieldNoteRecord) => {
    setToShare(null); setSharing(n.id!)
    try {
      await adminFetch('/api/admin/share-estimate', { estimateId: n.id })
      toast(`Estimate sent to client: ${n.clientName || n.clientEmail}`)
      await loadNotes()
    } catch (err) { toast(err instanceof Error ? err.message : 'The estimate was not sent.', 'error') }
    setSharing('')
  }

  /** Walk-in estimate: build a PDF to print and hand to the client (no email). */
  const printEstimate = async (n: FieldNoteRecord) => {
    setPrinting(n.id!)
    try {
      const amount = amountOf(n)
      const data = {
        number: n.invoiceNumber || `EST-${(n.id || '').slice(0, 6).toUpperCase()}`,
        date: new Date().toISOString().split('T')[0],
        clientName: n.clientName || '', clientPhone: n.clientPhone || '', clientEmail: n.clientEmail || '',
        clientAddress: n.address || '', propertyAddress: n.address || '',
        projectName: n.projectName || 'Estimate',
        items: [{ description: `${n.projectName || 'Work'}, as discussed`, quantity: 1, unitPrice: amount }],
        freeformDescription: n.nextSteps ? `Next steps: ${n.nextSteps}` : '',
        notes: `${TAX_NOTE}${n.notes ? `\n\n${n.notes}` : ''}`,
        signatureData: null,
      }
      const res = await adminFetch('/api/admin/generate-pdf', { type: 'contract', data })
      const blob = await res.blob()
      if (blob.type !== 'application/pdf' || blob.size < 500) throw new Error('The server did not return a PDF.')
      setPdf({ blob, filename: `estimate-${String(data.number).replace(/[^\w.-]/g, '_')}.pdf` })
    } catch (err) { toast(err instanceof Error ? err.message : 'The estimate could not be printed.', 'error') }
    setPrinting('')
  }

  /** Was this person referred by someone? Matched by email or phone. */
  const referredBy = (email?: string, phone?: string) => {
    const ek = emailKey(email); const pk = phoneKey(phone)
    if (!ek && !pk) return null
    return referrals.find(r => (ek && (r.referralEmailKey || emailKey(r.referralEmail)) === ek) || (pk && (r.referralPhoneKey || phoneKey(r.referralPhone)) === pk)) || null
  }

  const handleSave = async () => {
    if (!form.clientName.trim()) { alert('Add the client name first.'); return }
    const isNew = editing === 'new'
    const existing = isNew ? null : (editing as FieldNoteRecord)
    try {
      const id = existing?.id || newFieldNoteId()
      // 1. photos: upload the new ones, one at a time
      const fresh = photos.filter(p => p.blob)
      const saved: Photo[] = []
      let done = 0
      for (const p of photos) {
        if (p.blob) {
          done++
          setProgress(`Uploading photo ${done} of ${fresh.length}…`)
          const up = await uploadFieldPhoto(id, p.blob)
          saved.push({ ...p, url: up.url, path: up.path, blob: undefined })
        } else saved.push(p)
      }
      setPhotos(saved) // if a later step fails, a second try does not upload again
      // 2. the estimate itself
      setProgress('Saving the estimate…')
      // The client approved a specific price and scope. If any of that changes, the
      // approval no longer stands: the estimate becomes a revised estimate and must be
      // sent and approved again. We compare the fields the client actually sees and
      // signs off on — price, project name and the next steps/scope — ignoring only
      // whitespace so a trivial reformat doesn't reset the approval.
      const norm = (s?: string) => (s || '').replace(/\s+/g, ' ').trim()
      const materiallyChanged = !!existing && (
        amountOf(existing) !== form.estimatedAmount ||
        norm(existing.projectName) !== norm(form.projectName) ||
        norm(existing.nextSteps) !== norm(form.nextSteps)
      )
      const revised = !!existing?.clientApproval?.signedAt && !existing.contractId && materiallyChanged
      const note: FieldNoteRecord = {
        ...form, id,
        walkin: form.walkin,
        projectName: form.projectName.trim() || 'Estimate',
        estimatedCost: form.estimatedAmount ? usd(form.estimatedAmount) : '',
        photos: saved.map(p => p.url!).filter(Boolean),
        photoPaths: saved.map(p => p.path || ''),
        // a new estimate starts as "New"; editing never changes the status
        status: revised ? 'quoted' : existing ? statusOf(existing) : 'new',
        ...(revised ? { revisedAt: today(), statusChangedAt: today() } : {}),
        ...(existing ? {} : { statusChangedAt: today() }),
      }
      // Firestore rejects "undefined": drop empty optional fields
      Object.keys(note).forEach(k => (note as any)[k] === undefined && delete (note as any)[k])
      await saveFieldNote(note, isNew)
      if (revised) await updateFieldNote(id, { clientApproval: null })
      markSaved()
      for (const path of removedPaths) await deleteFieldPhoto(path)
      setRemovedPaths([])
      toast(revised ? `Revised estimate saved. ${note.clientName} needs to approve and sign the new version before you can create the contract — press Send again (or text the link).` : isNew ? `Estimate for ${note.clientName} saved as New` : `Estimate for ${note.clientName} saved`)
      setEditing(null)
      loadNotes()
    } catch (err) {
      console.error(err)
      alert(`The estimate was not saved. Your photos and notes are still on this screen: try again when the signal is better.\n\n${err instanceof Error ? err.message : String(err)}`)
    }
    setProgress('')
  }

  const changeStatus = async (n: FieldNoteRecord, to: EstimateStatus) => {
    setToDiscard(null)
    const patch = { status: to, statusChangedAt: today(), ...(to === 'reopened' ? { wasReopened: true } : {}) }
    try {
      await updateFieldNote(n.id!, patch)
      setNotes(prev => prev.map(x => (x.id === n.id ? { ...x, ...patch } : x)))
      toast(`${n.clientName || 'Estimate'}: status changed to ${STATUS[to].label}`)
    } catch (err) {
      alert(`The status was not changed.\n\n${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleDelete = async (n: FieldNoteRecord) => {
    setToDelete(null)
    try {
      await deleteFieldNote(n.id!)
      for (const path of n.photoPaths || []) await deleteFieldPhoto(path)
      setNotes(prev => prev.filter(x => x.id !== n.id))
      toast('Estimate deleted')
    } catch (err) {
      alert(`This could not be deleted. Please tell Ron.\n\n${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const ic = 'w-full bg-slate-800 border border-white/25 rounded-xl px-4 py-3.5 text-white text-base placeholder-slate-300 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none'
  const lc = 'text-sm font-medium text-white mb-1.5 block'
  const card = 'bg-slate-800/50 border border-white/25 rounded-2xl p-4 sm:p-6'

  // ── Editor ────────────────────────────────
  if (editing) return (
    <div className="p-4 sm:p-6 max-w-2xl mx-auto pb-28">
      <div className="flex items-center gap-3 mb-5">
        <button onClick={() => { if (progress) return; if (!markSaved.isDirty() || window.confirm('Leave without saving? The photos and notes on this screen will be lost.')) setEditing(null) }} aria-label="Back" className="p-2 -ml-2 text-white hover:bg-white/10 rounded-lg"><ArrowLeft className="w-6 h-6" /></button>
        <h1 className="text-xl font-bold text-white">{editing === 'new' ? 'New estimate' : 'Edit estimate'}</h1>
      </div>

      <div className="space-y-5">
        <div className={card}>
          <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2"><Camera className="w-5 h-5 text-blue-300" /> Photos</h2>
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={e => { addFiles(e.target.files); e.target.value = '' }} />
          <input ref={libraryRef} type="file" accept="image/*" multiple className="hidden" onChange={e => { addFiles(e.target.files); e.target.value = '' }} />
          {isMobile ? (
            <div className="grid grid-cols-2 gap-3">
              <button onClick={() => cameraRef.current?.click()} className="flex flex-col items-center justify-center gap-1.5 py-5 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700"><Camera className="w-7 h-7" /> Take a photo</button>
              <button onClick={() => libraryRef.current?.click()} className="flex flex-col items-center justify-center gap-1.5 py-5 rounded-xl bg-slate-700 text-white font-semibold hover:bg-slate-600"><ImagePlus className="w-7 h-7" /> Choose from phone</button>
            </div>
          ) : (
            <button onClick={() => libraryRef.current?.click()} className="w-full flex items-center justify-center gap-2 py-5 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700"><ImagePlus className="w-6 h-6" /> Choose photos to include in the estimate</button>
          )}
          {photos.length > 0 && (
            <div className="grid grid-cols-3 gap-3 mt-4">
              {photos.map(p => (
                <div key={p.key} className="relative aspect-square rounded-lg overflow-hidden bg-slate-900">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.preview} alt="" className="w-full h-full object-cover" />
                  <button onClick={() => removePhoto(p)} aria-label="Remove photo" className="absolute top-1 right-1 w-8 h-8 bg-red-600 text-white rounded-full flex items-center justify-center shadow"><X className="w-5 h-5" /></button>
                </div>
              ))}
            </div>
          )}
          <p className="text-sm text-white mt-3">{photos.length === 0 ? 'No photos yet.' : `${photos.length} photo${photos.length === 1 ? '' : 's'}. They are made smaller automatically so they upload fast.`}</p>
        </div>

        <div className={card}>
          <h2 className="text-lg font-semibold text-white mb-4">Client and job</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            <div><label className={lc}>Client name *</label><input value={form.clientName} onChange={e => set('clientName', e.target.value)} className={ic} autoComplete="off" /></div>
            <div><label className={lc}>Phone</label><input type="tel" inputMode="tel" value={form.clientPhone} onChange={e => set('clientPhone', e.target.value)} className={ic} /></div>
            <div><label className={lc}>Email</label><input type="email" inputMode="email" value={form.clientEmail} onChange={e => set('clientEmail', e.target.value)} className={ic} /></div>
            <div><label className={lc}>Type of work</label>
              <select value={form.serviceType} onChange={e => set('serviceType', e.target.value)} className={ic}>
                <option value="">Choose…</option>
                {SERVICES.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            {referredBy(form.clientEmail, form.clientPhone) && (
              <div className="sm:col-span-2 rounded-xl border border-purple-300 bg-purple-800 p-3 text-sm text-white">
                <p className="font-semibold text-white">This person was referred by {referredBy(form.clientEmail, form.clientPhone).referrerName || 'a client'}.</p>
                <p>{[referredBy(form.clientEmail, form.clientPhone).referrerPhone, referredBy(form.clientEmail, form.clientPhone).referrerEmail].filter(Boolean).join(' · ')}{referredBy(form.clientEmail, form.clientPhone).referrerIsClient ? ' · past client' : ''}</p>
              </div>
            )}
            <div className="sm:col-span-2"><label className={lc}>Job address</label><input value={form.address} onChange={e => set('address', e.target.value)} className={ic} /></div>
            <div className="sm:col-span-2"><label className={lc}>Short name for the job</label><input value={form.projectName} onChange={e => set('projectName', e.target.value)} placeholder="Example: Back deck replacement" className={ic} /></div>
          </div>
        </div>

        <div className={card}>
          <h2 className="text-lg font-semibold text-white mb-4">What you saw</h2>
          <div className="space-y-4">
            <div><label className={lc}>Site notes</label><textarea value={form.notes} onChange={e => set('notes', e.target.value)} rows={4} className={ic} /></div>
            <div><label className={lc}>Measurements</label><textarea value={form.measurements} onChange={e => set('measurements', e.target.value)} rows={3} className={ic} /></div>
            <div><label className={lc}>Materials needed</label><textarea value={form.materialsNeeded} onChange={e => set('materialsNeeded', e.target.value)} rows={3} className={ic} /></div>
          </div>
        </div>

        <div className={card}>
          <h2 className="text-lg font-semibold text-white mb-4">Estimate</h2>
          <div className="space-y-4">
            <div><label className={lc}>Estimated price, before tax</label><MoneyInput value={form.estimatedAmount} onChange={n => set('estimatedAmount', n)} className={ic} ariaLabel="Estimated price before tax" /><p className="text-sm text-white mt-1.5">Numbers only: 2000 means $2,000.00, 2050.5 means $2,050.50.</p><p className="mt-2 rounded-lg border border-amber-300 bg-amber-800 px-3 py-2 text-sm text-white">The client sees this note: "{TAX_NOTE}"</p></div>
            <label className={`flex items-start gap-3 rounded-xl border-2 p-4 cursor-pointer ${form.walkin ? 'border-teal-300 bg-teal-800' : 'border-white/30 bg-slate-800'}`}>
              <input type="checkbox" checked={form.walkin} onChange={e => set('walkin', e.target.checked)} className="mt-1 w-5 h-5 flex-shrink-0 accent-teal-500" />
              <span className="text-white text-sm">
                <span className="flex items-center gap-2 font-semibold text-base"><Store className="w-4 h-4" /> Non-tech / walk-in (print, don't email)</span>
                <span className="block mt-1">For an in-person client with no email. The estimate, contract and invoice work exactly the same, but you print each one to hand over instead of emailing it. You can change this before you print.</span>
              </span>
            </label>
            <div><label className={lc}>Next steps</label><textarea value={form.nextSteps} onChange={e => set('nextSteps', e.target.value)} rows={2} className={ic} /></div>
            <div>
              <label className={lc}>Follow up with the client on</label>
              <input type="date" value={form.followUpDate} min={localDay(0)} max={localDay(0, 5)} onChange={e => set('followUpDate', e.target.value)} className={ic} />
              <div className="flex flex-wrap gap-2 mt-2">
                {([['1 week', 7], ['2 weeks', 14], ['1 month', 30], ['3 months', 90], ['6 months', 182]] as const).map(([label, days]) => (
                  <button key={label} type="button" onClick={() => set('followUpDate', localDay(days))} className="px-3 py-1.5 rounded-full bg-slate-700 hover:bg-slate-600 text-white text-sm">{label}</button>
                ))}
                {form.followUpDate && <button type="button" onClick={() => set('followUpDate', '')} className="px-3 py-1.5 rounded-full border border-white/30 text-white text-sm">Clear</button>}
              </div>
              <p className="text-sm text-white mt-1.5">Optional. The list reminds you when this day arrives. Any date up to five years out works, including next year.</p>
            </div>
          </div>
        </div>
      </div>

      <div className="fixed bottom-0 inset-x-0 lg:left-64 z-30 bg-slate-950/95 backdrop-blur border-t border-white/25 p-3">
        <div className="max-w-2xl mx-auto">
          <button onClick={handleSave} disabled={!!progress} className="w-full flex items-center justify-center gap-2 py-4 rounded-xl bg-green-600 text-white text-base font-semibold hover:bg-green-700 disabled:opacity-80">
            {progress ? <><Loader2 className="w-5 h-5 animate-spin" /> {progress}</> : <><Save className="w-5 h-5" /> Save estimate and photos</>}
          </button>
        </div>
      </div>
    </div>
  )

  // ── List ──────────────────────────────────
  // Draft = not sent to the client yet. Sent = the client can see it.
  const inView = notes.filter(n => (view === 'drafts' ? !n.sharedWithClient : view === 'sent' ? !!n.sharedWithClient : true))
  const count = (f: 'open' | 'all' | EstimateStatus) =>
    inView.filter(n => (f === 'all' ? true : f === 'open' ? OPEN.includes(statusOf(n)) : statusOf(n) === f)).length
  const isDue = (n: FieldNoteRecord) => !!n.followUpDate && n.followUpDate <= today() && OPEN.includes(statusOf(n))
  const dueCount = notes.filter(isDue).length
  const q = search.trim().toLowerCase()
  const shown = inView
    .filter(n => (filter === 'all' ? true : filter === 'open' ? OPEN.includes(statusOf(n)) : statusOf(n) === filter))
    .filter(n => !q || [n.clientName, n.projectName, n.address, n.clientPhone, n.invoiceNumber].some(v => (v || '').toLowerCase().includes(q)))
    .sort((a, b) => Number(isDue(b)) - Number(isDue(a)))
  const filters: Array<'open' | 'all' | EstimateStatus> = ['open', 'new', 'quoted', 'accepted', 'reopened', 'contracted', 'declined', 'discarded', 'all']

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto">
      <div className="flex items-center justify-between gap-4 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-3"><ClipboardList className="w-6 h-6 text-sky-300" /> {view === 'drafts' ? 'Draft Estimates' : view === 'sent' ? 'Sent Estimates' : 'Estimates'}</h1>
          <p className="text-white text-sm mt-1">{view === 'drafts' ? 'Estimates you have not sent to the client yet.' : view === 'sent' ? 'Estimates the client can see on their page.' : 'Photos, notes and your price from a job visit. Send it to the client, then make the contract.'}</p>
        </div>
        <button onClick={startNew} className="flex-shrink-0 px-4 py-3 rounded-xl bg-green-600 text-white font-semibold hover:bg-green-700 flex items-center gap-2"><Plus className="w-5 h-5" /> New</button>
      </div>

      {!loading && !loadError && notes.length > 0 && (
        <>
          <div className="grid grid-cols-3 gap-2 mb-4">
            <button onClick={() => setFilter('open')} className="rounded-xl bg-slate-800/70 border border-white/25 p-3 text-left"><span className="block text-2xl font-bold text-white">{count('open')}</span><span className="text-xs text-white">Open</span></button>
            <button onClick={() => setFilter('open')} className={`rounded-xl border p-3 text-left ${dueCount ? 'bg-amber-800 border-amber-300' : 'bg-slate-800/70 border-white/25'}`}><span className="block text-2xl font-bold text-white">{dueCount}</span><span className="text-xs text-white">Follow-ups due</span></button>
            <button onClick={() => setFilter('contracted')} className="rounded-xl bg-slate-800/70 border border-white/25 p-3 text-left"><span className="block text-2xl font-bold text-white">{count('contracted') + count('invoiced')}</span><span className="text-xs text-white">In contract</span></button>
          </div>
          <div className="relative mb-3">
            <Search className="w-5 h-5 text-white absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by client, job, address or phone" className={ic + ' pl-11'} />
          </div>
          <div className="flex gap-2 overflow-x-auto pb-2 mb-4 -mx-4 px-4 sm:mx-0 sm:px-0">
            {filters.filter(f => f === 'open' || f === 'all' || count(f) > 0).map(f => (
              <button key={f} onClick={() => setFilter(f)} className={`flex-shrink-0 px-3.5 py-2 rounded-full text-sm font-medium border ${filter === f ? 'bg-white text-slate-900 border-white' : 'bg-slate-800 text-white border-white/30'}`}>
                {f === 'open' ? 'Open' : f === 'all' ? 'All' : STATUS[f].label} <span className={filter === f ? 'text-slate-700' : 'text-white'}>{count(f)}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="w-8 h-8 animate-spin text-blue-300" /></div>
      ) : loadError ? (
        <div className="rounded-xl border border-red-300 bg-red-800 p-4 text-white">The estimates could not be loaded. {loadError}</div>
      ) : notes.length === 0 ? (
        <div className={card + ' text-center py-12'}>
          <Camera className="w-12 h-12 text-white mx-auto mb-3" />
          <p className="text-white text-lg">No estimates yet</p>
          <p className="text-white text-sm mt-1 mb-5">At a job visit, press New, take your photos and write what you see.</p>
          <button onClick={startNew} className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-green-600 text-white font-semibold hover:bg-green-700"><Plus className="w-5 h-5" /> New estimate</button>
        </div>
      ) : shown.length === 0 ? (
        <div className={card + ' text-center py-10'}>
          <p className="text-white">Nothing here.</p>
          <button onClick={() => { setFilter('all'); setSearch('') }} className="mt-3 text-white underline">Show all estimates</button>
        </div>
      ) : (
        <div className="space-y-3">
          {shown.map(n => {
            const st = statusOf(n)
            const locked = st === 'discarded'
            // A revised estimate (edited after the client had approved it) is waiting
            // for the client to approve and sign the NEW version. Until they do,
            // Carlos cannot turn it into a contract — except walk-ins, which are
            // approved on paper rather than on the client's page.
            const awaitingReapproval = !!n.revisedAt && !n.clientApproval?.signedAt && !n.walkin
            const canContract = OPEN.includes(st) && !awaitingReapproval
            const inContract = st === 'contracted' || st === 'invoiced'
            return (
            <div key={n.id} className={card + (locked ? ' opacity-80' : '')}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold text-white text-lg truncate">{n.clientName || 'No name'}</h3>
                  <p className="text-white text-sm">{n.projectName}{n.createdAt ? ` · ${formatDate(n.createdAt)}` : ''}</p>
                </div>
                <span className={`flex-shrink-0 px-3 py-1 rounded-full border text-sm font-semibold flex items-center gap-1.5 ${STATUS[st].chip}`}>{locked && <Lock className="w-3.5 h-3.5" />}{STATUS[st].label}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-2 text-sm">
                {n.walkin && <span className="px-2.5 py-0.5 rounded-full bg-teal-700 text-white font-semibold flex items-center gap-1"><Store className="w-3.5 h-3.5" /> Walk-in</span>}
                {n.textedAt && <span className="px-2.5 py-0.5 rounded-full bg-sky-700 text-white font-semibold flex items-center gap-1"><MessageSquare className="w-3.5 h-3.5" /> Texted</span>}
                {amountOf(n) > 0 && <span className="px-2.5 py-0.5 rounded-full bg-green-800 text-white font-semibold">{usd(amountOf(n))} + tax</span>}
                {n.clientApproval?.signedAt && <span className="px-2.5 py-0.5 rounded-full bg-green-600 text-white font-semibold flex items-center gap-1"><CheckCircle className="w-3.5 h-3.5" /> Approved and signed by {n.clientApproval.name} {shortDay(n.clientApproval.signedAt.slice(0, 10))}</span>}
                {n.sharedWithClient && <span className="px-2.5 py-0.5 rounded-full bg-blue-800 text-white">Client can see it{n.sharedAt ? ` since ${shortDay(n.sharedAt)}` : ''}</span>}
                {referredBy(n.clientEmail, n.clientPhone) && <span className="px-2.5 py-0.5 rounded-full bg-purple-800 text-white">Referred by {referredBy(n.clientEmail, n.clientPhone).referrerName || 'a client'}</span>}
                {n.revisedAt && !n.clientApproval?.signedAt && <span className="px-2.5 py-0.5 rounded-full bg-amber-800 text-white font-semibold">Revised {shortDay(n.revisedAt)}: needs approval again</span>}
                {n.lastContractCancelled && !n.contractId && <span className="px-2.5 py-0.5 rounded-full bg-red-800 text-white">Contract {n.lastContractCancelled} was cancelled</span>}
                {n.wasReopened && st !== 'reopened' && <span className="px-2.5 py-0.5 rounded-full bg-amber-800 text-white">Came back after declining</span>}
                {n.followUpDate && OPEN.includes(st) && (
                  <span className={`px-2.5 py-0.5 rounded-full flex items-center gap-1.5 ${isDue(n) ? 'bg-red-600 text-white font-semibold' : 'bg-slate-700 text-white'}`}><CalendarClock className="w-3.5 h-3.5" />{isDue(n) ? `Follow up now (${shortDay(n.followUpDate)})` : `Follow up ${shortDay(n.followUpDate)}`}</span>
                )}
                {n.statusChangedAt && st !== 'new' && <span className="text-white">since {shortDay(n.statusChangedAt)}</span>}
              </div>
              {n.address && <p className="flex items-center gap-1.5 text-sm text-white mt-2"><MapPin className="w-4 h-4 text-blue-300 flex-shrink-0" />{n.address}</p>}
              {(n.clientPhone || n.address) && (
                <div className="flex flex-wrap gap-2 mt-3">
                  {n.clientPhone && <a href={`tel:${n.clientPhone}`} className="text-sm px-3 py-2 rounded-lg bg-slate-700 text-white hover:bg-slate-600 flex items-center gap-1.5"><Phone className="w-4 h-4" /> Call</a>}
                  {n.clientPhone && <a href={`sms:${n.clientPhone}`} className="text-sm px-3 py-2 rounded-lg bg-slate-700 text-white hover:bg-slate-600 flex items-center gap-1.5"><MessageSquare className="w-4 h-4" /> Text</a>}
                  {n.address && <a href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(n.address)}`} target="_blank" rel="noopener noreferrer" className="text-sm px-3 py-2 rounded-lg bg-slate-700 text-white hover:bg-slate-600 flex items-center gap-1.5"><Navigation className="w-4 h-4" /> Directions</a>}
                </div>
              )}
              {n.notes && <p className="text-white text-sm mt-3 whitespace-pre-line line-clamp-3">{n.notes}</p>}
              {n.photos?.length > 0 && (
                <div className="grid grid-cols-4 gap-2 mt-3">
                  {n.photos.slice(0, 4).map((p, i) => (
                    <div key={i} className="relative aspect-square rounded-lg overflow-hidden bg-slate-900">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={p} alt="" loading="lazy" className="w-full h-full object-cover" />
                      {i === 3 && n.photos.length > 4 && <span className="absolute inset-0 bg-black/60 text-white font-semibold flex items-center justify-center">+{n.photos.length - 4}</span>}
                    </div>
                  ))}
                </div>
              )}

              {/* Status and contract */}
              <div className="mt-4 pt-3 border-t border-white/25 grid sm:grid-cols-2 gap-2">
                {locked ? (
                  <p className="sm:col-span-2 text-sm text-white flex items-center gap-2"><Lock className="w-4 h-4" /> Discarded{n.statusChangedAt ? ` on ${shortDay(n.statusChangedAt)}` : ''}. It is closed for good and cannot be changed.</p>
                ) : inContract ? (
                  <p className="text-sm text-white self-center">The contract for this estimate is signed.</p>
                ) : (
                  <label className="text-sm text-white">
                    <span className="block mb-1">Change status</span>
                    <select value="" onChange={e => { const to = e.target.value as EstimateStatus; if (!to) return; to === 'discarded' ? setToDiscard(n) : changeStatus(n, to) }} className="w-full bg-slate-800 border border-white/30 rounded-lg px-3 py-2.5 text-white text-base">
                      <option value="">{STATUS[st].label} (now)</option>
                      {NEXT[st].map(to => <option key={to} value={to}>{STATUS[to].label}: {STATUS[to].hint.toLowerCase()}</option>)}
                    </select>
                  </label>
                )}
                {n.contractId ? (
                  <a href={`/admin/contracts?id=${n.contractId}`} className="self-end px-3 py-2.5 rounded-lg bg-violet-600 text-white font-medium hover:bg-violet-700 flex items-center justify-center gap-2"><FileSignature className="w-4 h-4" /> Open contract</a>
                ) : awaitingReapproval ? (
                  <span className="self-end px-3 py-2.5 rounded-lg bg-slate-700 text-white/70 font-medium flex items-center justify-center gap-2 cursor-not-allowed" title="The client must approve and sign the revised estimate first"><Lock className="w-4 h-4" /> Create contract</span>
                ) : canContract ? (
                  <a href={`/admin/contracts?fromEstimate=${n.id}`} className="self-end px-3 py-2.5 rounded-lg bg-violet-600 text-white font-medium hover:bg-violet-700 flex items-center justify-center gap-2"><FileSignature className="w-4 h-4" /> Create contract</a>
                ) : st === 'declined' ? (
                  <p className="self-end text-sm text-white">To make a contract, change the status to Reopened first.</p>
                ) : null}
                {awaitingReapproval && !n.contractId && (
                  <div className="sm:col-span-2 rounded-lg border border-amber-300 bg-amber-800 px-3 py-2.5 text-sm text-white">
                    <p className="font-semibold flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" /> Changes made — waiting on the client</p>
                    <p className="mt-0.5">You revised this estimate after it was approved, so the old approval no longer counts. Send it again and have the client approve and sign the new version before you create the contract.{n.clientEmail ? '' : ' Add their email first so they can approve it online, or text them the link.'}</p>
                  </div>
                )}
                {canContract && !n.contractId && !n.clientApproval?.signedAt && !n.revisedAt && !n.walkin && <p className="sm:col-span-2 text-sm text-white">The client has not approved this estimate on their page yet. You can still create the contract.</p>}
                {canContract && !n.contractId && n.walkin && <p className="sm:col-span-2 text-sm text-white">Walk-in: print the estimate to hand over, then create the contract. The contract is also printed and signed on paper.</p>}
              </div>

              <div className="flex flex-wrap items-center gap-2 mt-3">
                {!locked && (n.walkin ? (
                  <button onClick={() => printEstimate(n)} disabled={printing === n.id} className="text-sm px-3 py-2 rounded-lg bg-teal-600 text-white hover:bg-teal-700 flex items-center gap-1.5">
                    {printing === n.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} Preview &amp; print
                  </button>
                ) : (
                  <button onClick={() => (n.clientEmail ? setToShare(n) : toast('Add the client\'s email to the estimate first (Open / edit).', 'error'))} disabled={sharing === n.id} className="text-sm px-3 py-2 rounded-lg bg-blue-600 text-white hover:bg-blue-700 flex items-center gap-1.5">
                    {sharing === n.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} {n.sharedWithClient ? 'Send again' : 'Send to client'}
                  </button>
                ))}
                {!locked && <TextToClientButton email={n.clientEmail} phone={n.clientPhone} name={n.clientName} docType="estimate" docNumber={n.invoiceNumber} label={n.walkin ? 'Text link' : 'Text to client'} className="text-sm px-3 py-2 rounded-lg bg-sky-600 text-white hover:bg-sky-700 flex items-center gap-1.5" onSent={async () => { await updateFieldNote(n.id!, { textedAt: new Date().toISOString(), sharedWithClient: true, sharedAt: n.sharedAt || new Date().toISOString() }).catch(() => {}); loadNotes() }} />}
                {!locked && <button onClick={() => startEdit(n)} className="text-sm px-3 py-2 rounded-lg bg-slate-700 text-white hover:bg-slate-600 flex items-center gap-1.5"><Pencil className="w-4 h-4" /> Open / edit</button>}
                <button onClick={() => setToDelete(n)} className="text-sm px-3 py-2 rounded-lg bg-red-800 text-white hover:bg-red-700 flex items-center gap-1.5 ml-auto"><Trash2 className="w-4 h-4" /> Delete</button>
              </div>
            </div>
          )})}
        </div>
      )}

      <SendSummary
        open={!!toShare} kind="Estimate"
        clientName={toShare?.clientName || ''} clientEmail={toShare?.clientEmail || ''} project={toShare?.projectName}
        rows={[
          { label: 'Photos the client will see', value: String(toShare?.photos?.length || 0) },
          ...(toShare?.nextSteps ? [{ label: 'Next steps', value: toShare.nextSteps }] : []),
          { label: 'Kept private', value: 'Site notes, measurements, materials' },
          { label: 'Tax note shown to the client', value: 'Taxes not included', highlight: true },
        ]}
        totalLabel="Estimated price, before tax" total={toShare && amountOf(toShare) ? usd(amountOf(toShare)) : 'Not set'}
        note="The client gets an email with a private link to their page, where they can approve and sign the estimate or write you a note."
        checks={[!!toShare && !amountOf(toShare) && 'There is no estimated price on this estimate.']}
        sending={false} sendLabel="Send estimate"
        onEdit={() => { const n = toShare; setToShare(null); if (n) startEdit(n) }} onSend={() => toShare && shareWithClient(toShare)}
      />

      <ConfirmDialog
        open={!!toDiscard} danger
        title={`Discard the estimate for ${toDiscard?.clientName || 'this client'}?`}
        confirmLabel="Yes, discard for good" cancelLabel="Keep it open"
        onCancel={() => setToDiscard(null)} onConfirm={() => toDiscard && changeStatus(toDiscard, 'discarded')}
      >
        <p>Discarded is final. You will not be able to change its status, edit it, or create an invoice from it.</p>
        <p>If the client only said "not now", choose <strong>Declined</strong> instead: a declined estimate can be reopened when they come back.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={!!toDelete} danger
        title={`Delete the estimate for ${toDelete?.clientName || 'this client'}?`}
        confirmLabel="Yes, delete it" cancelLabel="Keep it"
        onCancel={() => setToDelete(null)} onConfirm={() => toDelete && handleDelete(toDelete)}
      >
        <p>The notes and photos will be removed from the portal for good.</p>
        {toDelete?.contractId && <p>The contract made from it is <strong>not</strong> deleted.</p>}
      </ConfirmDialog>

      <PdfDialog pdf={pdf} onClose={() => setPdf(null)} />
    </div>
  )
}
