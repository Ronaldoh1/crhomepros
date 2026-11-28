'use client'

// Archives: finished projects, grouped per project rather than by document type.
// Each card is one project (the estimate and the contract + invoice made from it),
// with the three document types colour-coded to match the left menu
// (estimate = sky, contract = violet, invoice = orange). Carlos can open or
// download any document's PDF, restore the whole project, or search.

import { useEffect, useMemo, useState } from 'react'
import {
  Archive, Loader2, Search, RotateCcw, FileText, FileSignature, Receipt,
  Download, ExternalLink, Store,
} from 'lucide-react'
import {
  getFieldNotes, getAllDocuments, setProjectArchived, setDocumentArchived,
  type FieldNoteRecord, type DocumentRecord,
} from '@/lib/firebase-auth'
import { adminFetch } from '@/lib/admin-api'
import { usd, TAX_NOTE } from '@/lib/payment-plan'
import { useToast } from '../_components/Toast'
import { PdfDialog, type ReadyPdf } from '../_components/PdfDialog'
import { pingNotifications } from '../_components/Notifications'

type DocKind = 'estimate' | 'contract' | 'invoice'

interface Project {
  key: string            // estimate id, or doc id for an estimate-less document
  estimate: FieldNoteRecord | null
  contracts: DocumentRecord[]
  invoices: DocumentRecord[]
  clientName: string
  projectName: string
  archivedAt: string
  amount: number         // best-known project value, for display
}

const KIND_STYLE: Record<DocKind, { chip: string; rail: string; icon: any; label: string }> = {
  estimate: { chip: 'bg-sky-700', rail: 'border-sky-400', icon: FileText, label: 'Estimate' },
  contract: { chip: 'bg-violet-700', rail: 'border-violet-400', icon: FileSignature, label: 'Contract' },
  invoice: { chip: 'bg-orange-600', rail: 'border-orange-400', icon: Receipt, label: 'Invoice' },
}

const ms = (t: any) => (t?.toDate ? t.toDate().getTime() : t ? new Date(t).getTime() : 0)
const amountOf = (n: FieldNoteRecord) => n.estimatedAmount || Number((n.estimatedCost || '').replace(/[^\d.]/g, '')) || 0

export default function ArchivesPage() {
  const toast = useToast()
  const [notes, setNotes] = useState<FieldNoteRecord[]>([])
  const [docs, setDocs] = useState<DocumentRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState('')
  const [pdf, setPdf] = useState<ReadyPdf | null>(null)

  const load = async () => {
    setLoading(true)
    try {
      const [n, d] = await Promise.all([getFieldNotes(), getAllDocuments()])
      setNotes(n.filter(x => x.archived))
      setDocs(d.filter(x => x.archived))
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not load archives.', 'error') }
    setLoading(false)
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Group archived documents into projects, keyed by the estimate they came from.
  const projects = useMemo<Project[]>(() => {
    const byKey = new Map<string, Project>()
    const ensure = (key: string): Project => {
      let p = byKey.get(key)
      if (!p) { p = { key, estimate: null, contracts: [], invoices: [], clientName: '', projectName: '', archivedAt: '', amount: 0 }; byKey.set(key, p) }
      return p
    }
    for (const n of notes) {
      const p = ensure(n.id!)
      p.estimate = n
      p.clientName = n.clientName || p.clientName
      p.projectName = n.projectName || p.projectName
      p.amount = amountOf(n) || p.amount
      p.archivedAt = n.archivedAt || p.archivedAt
    }
    for (const d of docs) {
      const key = d.estimateId || d.id!
      const p = ensure(key)
      p.clientName = p.clientName || d.clientName || ''
      p.projectName = p.projectName || d.projectName || ''
      p.archivedAt = p.archivedAt || d.archivedAt || ''
      if (d.total) p.amount = p.amount || d.total
      if (d.type === 'contract') p.contracts.push(d)
      else if (d.type === 'invoice') p.invoices.push(d)
    }
    const list = Array.from(byKey.values())
    list.sort((a, b) => ms(b.archivedAt) - ms(a.archivedAt))
    return list
  }, [notes, docs])

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    if (!term) return projects
    return projects.filter(p =>
      p.clientName.toLowerCase().includes(term) ||
      p.projectName.toLowerCase().includes(term) ||
      p.estimate?.invoiceNumber?.toLowerCase().includes(term) ||
      p.contracts.some(c => (c.number || '').toLowerCase().includes(term)) ||
      p.invoices.some(i => (i.number || '').toLowerCase().includes(term))
    )
  }, [projects, q])

  const restore = async (p: Project) => {
    setBusy(p.key)
    try {
      if (p.estimate) await setProjectArchived(p.estimate.id!, false)
      else await Promise.all([...p.contracts, ...p.invoices].map(d => setDocumentArchived(d.id!, false)))
      toast('Project restored to your working lists.')
      pingNotifications()
      await load()
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not restore.', 'error') }
    setBusy('')
  }

  // Build a document's PDF for viewing / download.
  const openPdf = async (kind: DocKind, p: Project, d?: DocumentRecord) => {
    const id = `${kind}-${d?.id || p.key}`
    setBusy(id)
    try {
      let type: 'contract' | 'invoice' = 'contract'
      let data: any
      let name = ''
      if (kind === 'estimate' && p.estimate) {
        const n = p.estimate
        type = 'contract'
        data = {
          number: n.invoiceNumber || `EST-${(n.id || '').slice(0, 6).toUpperCase()}`,
          date: new Date(ms(n.createdAt) || Date.now()).toISOString().split('T')[0],
          clientName: n.clientName || '', clientPhone: n.clientPhone || '', clientEmail: n.clientEmail || '',
          clientAddress: n.address || '', propertyAddress: n.address || '',
          projectName: n.projectName || 'Estimate',
          items: [{ description: `${n.projectName || 'Work'}, as discussed`, quantity: 1, unitPrice: amountOf(n) }],
          notes: TAX_NOTE, signatureData: null,
        }
        name = `estimate-${String(data.number).replace(/[^\w.-]/g, '_')}.pdf`
      } else if (d) {
        type = d.type === 'invoice' ? 'invoice' : 'contract'
        data = { ...d, signatureData: d.signatureData ?? null }
        name = `${type}-${String(d.number).replace(/[^\w.-]/g, '_')}.pdf`
      }
      const res = await adminFetch('/api/admin/generate-pdf', { type, data })
      const blob = await res.blob()
      if (blob.type !== 'application/pdf' || blob.size < 500) throw new Error('The server did not return a PDF.')
      setPdf({ blob, filename: name })
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not open the PDF.', 'error') }
    setBusy('')
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
      <div className="flex items-center justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-3"><Archive className="w-6 h-6 text-blue-300" /> Archives</h1>
          <p className="text-white text-sm mt-1">Finished projects, grouped by job. Each shows its estimate, contract and invoice together.</p>
        </div>
      </div>

      <div className="relative mb-5">
        <Search className="w-4 h-4 text-white absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          value={q} onChange={e => setQ(e.target.value)}
          placeholder="Search by client, project or document number"
          className="w-full bg-slate-800 border border-white/25 rounded-xl pl-9 pr-4 py-2.5 text-white placeholder:text-white/60"
        />
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20"><Loader2 className="w-7 h-7 text-blue-300 animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-white/20 bg-slate-800/40 p-10 text-center text-white">
          <Archive className="w-10 h-10 mx-auto mb-3 text-white/60" />
          <p className="font-semibold">{q ? 'No archived projects match your search.' : 'No archived projects yet.'}</p>
          {!q && <p className="text-sm text-white/70 mt-1">When a job is paid in full you can archive it, and it will show up here.</p>}
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map(p => (
            <div key={p.key} className="rounded-2xl border border-white/20 bg-slate-800/50 overflow-hidden">
              <div className="flex items-start justify-between gap-3 p-4 border-b border-white/15">
                <div className="min-w-0">
                  <h2 className="font-bold text-white truncate">{p.projectName || 'Project'}</h2>
                  <p className="text-sm text-white/80 truncate">{p.clientName}{p.amount ? ` · ${usd(p.amount)}` : ''}{p.estimate?.walkin ? ' · Walk-in' : ''}</p>
                  {p.archivedAt && <p className="text-xs text-white/50 mt-0.5">Archived {new Date(p.archivedAt).toLocaleDateString()}</p>}
                </div>
                <button onClick={() => restore(p)} disabled={busy === p.key} className="flex-shrink-0 text-sm px-3 py-2 rounded-lg bg-slate-700 text-white hover:bg-slate-600 flex items-center gap-1.5 disabled:opacity-50">
                  {busy === p.key ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />} Restore
                </button>
              </div>

              <div className="p-4 space-y-2">
                {p.estimate && <DocRow kind="estimate" title={`Estimate${p.estimate.invoiceNumber ? ` ${p.estimate.invoiceNumber}` : ''}`} sub={p.estimate.projectName} walkin={p.estimate.walkin} busyId={`estimate-${p.key}`} busy={busy} onOpen={() => openPdf('estimate', p)} openHref={`/admin/estimates?open=${p.estimate.id}`} />}
                {p.contracts.map(c => <DocRow key={c.id} kind="contract" title={`Contract ${c.number}`} sub={statusText(c)} walkin={c.walkin} busyId={`contract-${c.id}`} busy={busy} onOpen={() => openPdf('contract', p, c)} openHref={`/admin/contracts?id=${c.id}`} />)}
                {p.invoices.map(i => <DocRow key={i.id} kind="invoice" title={`Invoice ${i.number}`} sub={statusText(i)} walkin={i.walkin} busyId={`invoice-${i.id}`} busy={busy} onOpen={() => openPdf('invoice', p, i)} openHref={`/admin/invoices?id=${i.id}`} />)}
                {!p.estimate && !p.contracts.length && !p.invoices.length && <p className="text-sm text-white/60">This project has no documents.</p>}
              </div>
            </div>
          ))}
        </div>
      )}

      <PdfDialog pdf={pdf} onClose={() => setPdf(null)} />
    </div>
  )
}

function statusText(d: DocumentRecord): string {
  if (d.status === 'paid') return 'Paid in full'
  if (d.status === 'void') return 'Void'
  if (d.status === 'cancelled') return 'Cancelled'
  if (d.status === 'signed') return 'Signed'
  if (d.status === 'sent') return 'Sent'
  return d.status
}

function DocRow({
  kind, title, sub, walkin, busyId, busy, onOpen, openHref,
}: {
  kind: DocKind; title: string; sub?: string; walkin?: boolean
  busyId: string; busy: string; onOpen: () => void; openHref: string
}) {
  const s = KIND_STYLE[kind]
  const Icon = s.icon
  return (
    <div className={`flex items-center gap-3 rounded-xl border-l-4 ${s.rail} bg-slate-900/50 pl-3 pr-2 py-2.5`}>
      <span className={`flex-shrink-0 w-8 h-8 rounded-lg ${s.chip} flex items-center justify-center`}><Icon className="w-4 h-4 text-white" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-white font-semibold text-sm truncate">{title}{walkin && <span className="ml-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-teal-700 text-white text-[10px] font-semibold align-middle"><Store className="w-2.5 h-2.5" /> Walk-in</span>}</p>
        {sub && <p className="text-xs text-white/70 truncate">{sub}</p>}
      </div>
      <button onClick={onOpen} disabled={busy === busyId} title="Open / download PDF" className="flex-shrink-0 p-2 rounded-lg bg-slate-700 text-white hover:bg-slate-600 disabled:opacity-50">
        {busy === busyId ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
      </button>
      <a href={openHref} title="Open in editor" className="flex-shrink-0 p-2 rounded-lg bg-slate-700 text-white hover:bg-slate-600"><ExternalLink className="w-4 h-4" /></a>
    </div>
  )
}
