import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Info,
  RefreshCw,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { CATEGORY_VALUES, type ReportCategory } from '@civicops/contracts';
import { api, newIdempotencyKey, uploadReportAttachment } from '../lib/api';
import { useAuth } from '../lib/auth';
import { cn, formatBytes, formatCategory, roleHomePath, sha256FileHex } from '../lib/format';
import type { PendingUpload, ReportSummary } from '../lib/types';
import { CategoryIcon } from '../components/badges';
import { LeafletMap } from '../components/LeafletMap';
import {
  Button,
  Card,
  ErrorBanner,
  Field,
  Input,
  PageHeader,
  Textarea,
  useToast,
} from '../components/ui';

const DRAFT_STORAGE_KEY = 'civicops:report-new-draft';

export function ReportNewPage() {
  const navigate = useNavigate();
  const { role, session } = useAuth();
  const backHref = roleHomePath(role, session?.user.platformRole);
  const { push } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDraft = () => {
    try {
      const raw = sessionStorage.getItem(DRAFT_STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as {
        category?: ReportCategory;
        requiredSkill?: string;
        title?: string;
        description?: string;
        locationText?: string;
        withoutPin?: boolean;
        coords?: { lat: number; lng: number } | null;
      };
    } catch {
      return null;
    }
  };
  const initialDraft = loadDraft();

  const [category, setCategory] = useState<ReportCategory>(initialDraft?.category ?? 'streetlight');
  const [requiredSkill, setRequiredSkill] = useState(initialDraft?.requiredSkill ?? '');
  const [title, setTitle] = useState(initialDraft?.title ?? '');
  const [description, setDescription] = useState(initialDraft?.description ?? '');
  const [locationText, setLocationText] = useState(initialDraft?.locationText ?? '');
  const [withoutPin, setWithoutPin] = useState(initialDraft?.withoutPin ?? false);
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(
    initialDraft?.coords !== undefined
      ? initialDraft.coords
      : { lat: 12.9716, lng: 77.5946 },
  );
  const [latInput, setLatInput] = useState(String(coords?.lat ?? '12.9716'));
  const [lngInput, setLngInput] = useState(String(coords?.lng ?? '77.5946'));
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [createdReport, setCreatedReport] = useState<ReportSummary | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (createdReport) return;
    try {
      sessionStorage.setItem(
        DRAFT_STORAGE_KEY,
        JSON.stringify({
          category,
          requiredSkill,
          title,
          description,
          locationText,
          withoutPin,
          coords,
        }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [category, requiredSkill, title, description, locationText, withoutPin, coords, createdReport]);

  useEffect(() => {
    const hasPendingRetries =
      Boolean(createdReport) && uploads.some((u) => u.status === 'failed' || u.status === 'queued');
    if (!hasPendingRetries) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [createdReport, uploads]);

  const syncCoords = (next: { lat: number; lng: number }) => {
    setCoords(next);
    setLatInput(String(next.lat));
    setLngInput(String(next.lng));
  };

  const handleManualLatLng = (latStr: string, lngStr: string) => {
    setLatInput(latStr);
    setLngInput(lngStr);
    const lat = Number.parseFloat(latStr);
    const lng = Number.parseFloat(lngStr);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180
    ) {
      setCoords({ lat, lng });
    }
  };

  const addFiles = async (fileList: FileList | null) => {
    if (!fileList) return;
    const allowed = new Set(['image/jpeg', 'image/png', 'image/webp']);
    const additions: PendingUpload[] = [];

    for (const file of Array.from(fileList)) {
      if (!allowed.has(file.type)) {
        push({
          tone: 'error',
          title: 'Unsupported file type',
          description: `${file.name} must be JPEG, PNG, or WebP.`,
        });
        continue;
      }
      if (file.size > 10 * 1024 * 1024) {
        push({
          tone: 'error',
          title: 'File too large',
          description: `${file.name} exceeds the 10 MB limit.`,
        });
        continue;
      }
      const checksumSha256 = await sha256FileHex(file).catch(() => undefined);
      additions.push({
        localId: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        file,
        evidenceStage: 'initial',
        checksumSha256,
        status: 'queued',
      });
    }

    setUploads((prev) => [...prev, ...additions].slice(0, 5));
  };

  const retrySingleUpload = async (reportId: string, item: PendingUpload) => {
    setUploads((prev) =>
      prev.map((u) => (u.localId === item.localId ? { ...u, status: 'uploading', errorMessage: undefined } : u)),
    );
    try {
      const res = await uploadReportAttachment(
        reportId,
        item.file,
        item.evidenceStage,
        item.checksumSha256,
      );
      setUploads((prev) =>
        prev.map((u) =>
          u.localId === item.localId ? { ...u, status: 'uploaded', attachmentId: res.id } : u,
        ),
      );
      push({ tone: 'success', title: 'Photo uploaded', description: item.file.name });
    } catch (err) {
      setUploads((prev) =>
        prev.map((u) =>
          u.localId === item.localId
            ? {
                ...u,
                status: 'failed',
                errorMessage: err instanceof Error ? err.message : 'Storage unavailable — retry later.',
              }
            : u,
        ),
      );
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (title.trim().length < 4) errs.title = 'Enter a short summary (at least 4 characters).';
    if (description.trim().length < 10)
      errs.description = 'Describe the issue in at least 10 characters.';
    if (locationText.trim().length < 4)
      errs.locationText = 'Provide a street address or nearby landmark.';
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setSubmitting(true);
    setError(null);

    try {
      const payload = {
        category,
        ...(requiredSkill.trim() ? { requiredSkill: requiredSkill.trim() } : {}),
        title: title.trim(),
        description: description.trim(),
        locationText: locationText.trim(),
        ...(!withoutPin && coords ? { latitude: coords.lat, longitude: coords.lng } : {}),
      };

      const report = await api.post<ReportSummary>('/reports', payload, {
        idempotencyKey: newIdempotencyKey(),
      });
      try {
        sessionStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch {
        // Ignore
      }

      let failedCount = 0;
      if (uploads.length > 0) {
        const nextUploads = [...uploads];
        for (let i = 0; i < nextUploads.length; i += 1) {
          const item = nextUploads[i]!;
          if (item.status === 'uploaded') continue;
          try {
            const res = await uploadReportAttachment(
              report.id,
              item.file,
              item.evidenceStage,
              item.checksumSha256,
            );
            nextUploads[i] = { ...item, status: 'uploaded', attachmentId: res.id };
          } catch (err) {
            failedCount += 1;
            nextUploads[i] = {
              ...item,
              status: 'failed',
              errorMessage:
                err instanceof Error ? err.message : 'Upload storage unavailable. Retry below.',
            };
          }
        }
        setUploads(nextUploads);
      }

      if (failedCount > 0) {
        setCreatedReport(report);
        push({
          tone: 'warning',
          title: `Report ${report.reportNumber} submitted`,
          description: `${failedCount} photo(s) failed to upload. You can retry upload here.`,
        });
      } else {
        push({
          tone: 'success',
          title: `Report ${report.reportNumber} submitted`,
          description: 'An officer will review and triage your report shortly.',
        });
        navigate(`/reports/${report.id}`);
      }
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title="Report an issue"
        description="Submit a municipal service request with location details and optional photos."
        actions={
          <Link
            to={backHref}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-sm font-bold text-[#0F172A] hover:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back
          </Link>
        }
      />

      {error !== null && <ErrorBanner error={error} />}

      {createdReport && (
        <Card className="border-amber-300 bg-amber-50 p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
              <div>
                <p className="text-sm font-bold text-amber-950">
                  Report <span className="tabular-nums">{createdReport.reportNumber}</span> saved
                  without some photos
                </p>
                <p className="text-xs text-amber-900">
                  Storage may be temporarily offline. Retry failed attachments below or continue to
                  the report detail page.
                </p>
              </div>
            </div>
            <Link
              to={`/reports/${createdReport.id}`}
              className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-lg bg-[#0F172A] px-4 text-xs font-bold text-white hover:bg-slate-800"
            >
              View report
            </Link>
          </div>
          <ul className="mt-4 space-y-2">
            {uploads.map((u) => (
              <li
                key={u.localId}
                className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs"
              >
                <span className="truncate font-bold text-[#0F172A]">{u.file.name}</span>
                {u.status === 'uploaded' ? (
                  <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" /> Uploaded
                  </span>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      loading={u.status === 'uploading'}
                      onClick={() => retrySingleUpload(createdReport.id, u)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Retry upload
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-[#DC2626]"
                      aria-label={`Remove ${u.file.name}`}
                      onClick={() =>
                        setUploads((prev) => prev.filter((item) => item.localId !== u.localId))
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Remove
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Category */}
        <Card className="p-5 sm:p-6">
          <fieldset className="space-y-3">
            <legend className="text-base font-bold text-[#0F172A]">1. Choose a category</legend>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {CATEGORY_VALUES.map((cat) => {
                const selected = category === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setCategory(cat)}
                    className={cn(
                      'flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl border px-3 py-3 text-center text-xs font-bold transition',
                      selected
                        ? 'border-[#0369A1] bg-sky-50 text-[#0369A1] ring-2 ring-[#0369A1]/25'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50',
                    )}
                  >
                    <CategoryIcon category={cat} className="h-5 w-5" />
                    <span>{formatCategory(cat)}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        </Card>

        {/* Details */}
        <Card className="space-y-4 p-5 sm:p-6">
          <h2 className="text-base font-bold text-[#0F172A]">2. Describe the issue</h2>
          <Field
            id="rep-title"
            label="Short title"
            required
            error={fieldErrors.title}
          >
            <Input
              id="rep-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={160}
              aria-invalid={Boolean(fieldErrors.title)}
              placeholder="Streetlight out near Oak & 4th crosswalk"
            />
          </Field>

          <Field
            id="rep-desc"
            label="Description"
            hint="Include helpful details such as pole ID, severity, or time of day."
            required
            error={fieldErrors.description}
          >
            <Textarea
              id="rep-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={4000}
              aria-invalid={Boolean(fieldErrors.description)}
              placeholder="Pole #14 has been completely dark for 3 nights next to the school crosswalk."
            />
          </Field>

          <Field
            id="rep-skill"
            label="Required specialist skill (optional)"
            hint="Helps auto-dispatch match certified technicians (e.g. electrical, asphalt, plumbing, drainage)."
          >
            <Input
              id="rep-skill"
              value={requiredSkill}
              onChange={(e) => setRequiredSkill(e.target.value)}
              maxLength={64}
              placeholder="e.g. electrical"
            />
          </Field>
        </Card>

        {/* Location */}
        <Card className="space-y-4 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#0F172A]">3. Location</h2>
            <label className="inline-flex min-h-[36px] items-center gap-2 text-xs font-bold text-slate-700">
              <input
                type="checkbox"
                checked={withoutPin}
                onChange={(e) => setWithoutPin(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-[#0369A1]"
              />
              Submit without map pin (address only)
            </label>
          </div>

          <Field
            id="rep-location"
            label="Street address or landmark"
            hint="Always required so crews can locate the site even if GPS or maps are unavailable."
            required
            error={fieldErrors.locationText}
          >
            <Input
              id="rep-location"
              value={locationText}
              onChange={(e) => setLocationText(e.target.value)}
              maxLength={300}
              aria-invalid={Boolean(fieldErrors.locationText)}
              placeholder="Oak Ave & 4th St crosswalk, North Gate"
            />
          </Field>

          {!withoutPin && (
            <>
              <LeafletMap
                mode="picker"
                value={coords}
                onChange={syncCoords}
                heightClass="h-[300px]"
                ariaLabel="Click or drag pin to mark issue location"
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field id="rep-lat" label="Latitude (keyboard alternative)">
                  <Input
                    id="rep-lat"
                    type="number"
                    step="0.000001"
                    min={-90}
                    max={90}
                    className="tabular-nums"
                    value={latInput}
                    onChange={(e) => handleManualLatLng(e.target.value, lngInput)}
                  />
                </Field>
                <Field id="rep-lng" label="Longitude (keyboard alternative)">
                  <Input
                    id="rep-lng"
                    type="number"
                    step="0.000001"
                    min={-180}
                    max={180}
                    className="tabular-nums"
                    value={lngInput}
                    onChange={(e) => handleManualLatLng(latInput, e.target.value)}
                  />
                </Field>
              </div>
            </>
          )}
        </Card>

        {/* Photos */}
        <Card className="space-y-4 p-5 sm:p-6">
          <h2 className="text-base font-bold text-[#0F172A]">4. Photos (optional)</h2>
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void addFiles(e.dataTransfer.files);
            }}
            className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-6 py-8 text-center transition hover:border-[#0369A1]"
          >
            <UploadCloud className="h-8 w-8 text-slate-500" aria-hidden="true" />
            <p className="mt-2 text-sm font-bold text-[#0F172A]">
              Drag photos here or choose files
            </p>
            <p className="mt-1 text-xs text-slate-500">JPEG, PNG, or WebP · max 10 MB each (up to 5)</p>
            <input
              ref={fileInputRef}
              type="file"
              aria-label="Upload report photos"
              accept="image/jpeg,image/png,image/webp"
              multiple
              className="sr-only"
              onChange={(e) => {
                void addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <Button
              variant="outline"
              size="sm"
              className="mt-4"
              onClick={() => fileInputRef.current?.click()}
            >
              Select photos
            </Button>
          </div>

          {uploads.length > 0 && (
            <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
              {uploads.map((u) => (
                <li key={u.localId} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-[#0F172A]">{u.file.name}</p>
                    <p className="tabular-nums text-xs text-slate-500">
                      {formatBytes(u.file.size)}
                      {u.errorMessage ? ` · ${u.errorMessage}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUploads((prev) => prev.filter((item) => item.localId !== u.localId))}
                    aria-label={`Remove ${u.file.name}`}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-rose-50 hover:text-[#DC2626]"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Human review notice */}
        <div className="flex items-start gap-2.5 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-950">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#0369A1]" aria-hidden="true" />
          <p>
            Automated category or priority suggestions are assistive only — every report is always
            reviewed by municipal staff before dispatch.
          </p>
        </div>

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Link
            to={backHref}
            className="inline-flex min-h-[48px] items-center justify-center rounded-lg border border-slate-300 bg-white px-5 text-sm font-bold text-[#0F172A] hover:bg-slate-50"
          >
            Cancel
          </Link>
          <Button
            type="submit"
            size="lg"
            loading={submitting}
            disabled={Boolean(createdReport)}
          >
            Submit report
          </Button>
        </div>
      </form>
    </div>
  );
}
