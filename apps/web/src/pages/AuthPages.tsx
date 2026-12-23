import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ChevronDown, ChevronUp, KeyRound, ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { api, ApiError } from '../lib/api';
import { formatRole, roleHomePath } from '../lib/format';
import { BrandMark } from '../components/AppShell';
import { Button, ErrorBanner, Field, Input } from '../components/ui';

const DEMO_ACCOUNTS = [
  { label: 'Citizen', email: 'citizen@metro-city.example', desc: 'Report & track issues' },
  { label: 'Officer', email: 'officer@metro-city.example', desc: 'Triage, AI review & dispatch' },
  { label: 'Field Worker', email: 'worker@metro-city.example', desc: 'Priya Lighting Tech (mobile)' },
  { label: 'Supervisor', email: 'supervisor@metro-city.example', desc: 'Verify fixes & analytics' },
  { label: 'Org Admin', email: 'admin@metro-city.example', desc: 'Depts, zones, users & DLQ' },
  { label: 'Platform Admin', email: 'platform@civicops.example', desc: 'Multi-org oversight' },
] as const;

function AuthSplitLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-screen bg-[#F8FAFC] lg:grid-cols-12">
      <div className="hidden flex-col justify-between bg-[#0F172A] p-10 text-white lg:col-span-5 lg:flex">
        <Link to="/" className="w-fit">
          <BrandMark inverse />
        </Link>
        <div className="space-y-4">
          <p className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-800 px-3 py-1 text-xs font-bold text-sky-300">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Accountable municipal workflows
          </p>
          <h1 className="text-3xl leading-tight font-bold">
            Clear ownership for every service request.
          </h1>
          <p className="max-w-sm text-sm leading-relaxed text-slate-300">
            Role-aware queues for citizens, officers, field crews, supervisors, and administrators
            on one real-time operational timeline.
          </p>
        </div>
        <p className="text-xs text-slate-400">
          HTTP-only cookie sessions · Multi-tenant isolated · WCAG 2.1 AA
        </p>
      </div>

      <main className="flex flex-col items-center justify-center px-5 py-10 lg:col-span-7 lg:px-12">
        <div className="mb-8 self-start lg:hidden">
          <Link to="/">
            <BrandMark />
          </Link>
        </div>
        <div className="w-full max-w-md space-y-6">
          <div>
            <h2 className="text-2xl font-bold text-[#0F172A] sm:text-3xl">{title}</h2>
            <p className="mt-1 text-sm text-slate-600">{subtitle}</p>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [orgSlug, setOrgSlug] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [demoOpen, setDemoOpen] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const session = await login({
        email: email.trim(),
        password,
        organisationSlug: orgSlug.trim() || undefined,
      });
      const fallback = roleHomePath(session.membership?.role, session.user.platformRole);
      navigate(from && from !== '/login' ? from : fallback, { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthSplitLayout
      title="Sign in to CivicOps"
      subtitle="Enter your organisation email and password to continue."
    >
      {error !== null && <ErrorBanner error={error} />}

      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <Field id="login-email" label="Email address" required>
          <Input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@metro-city.example"
          />
        </Field>

        <Field id="login-password" label="Password" required>
          <Input
            id="login-password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter password"
          />
        </Field>

        <Field
          id="login-org"
          label="Organisation slug"
          hint="Optional — required only if your email belongs to multiple organisations."
        >
          <Input
            id="login-org"
            type="text"
            value={orgSlug}
            onChange={(e) => setOrgSlug(e.target.value)}
            placeholder="metro-city"
          />
        </Field>

        <Button type="submit" loading={submitting} className="w-full" size="lg">
          Sign in
        </Button>
      </form>

      <p className="text-center text-sm text-slate-600">
        Need a new workspace?{' '}
        <Link to="/register" className="font-bold text-[#0369A1] hover:underline">
          Register a demo organisation
        </Link>
      </p>

      {import.meta.env.DEV && (
        <div className="rounded-xl border border-slate-200 bg-white">
          <button
            type="button"
            onClick={() => setDemoOpen((v) => !v)}
            aria-expanded={demoOpen}
            className="flex min-h-[44px] w-full items-center justify-between px-4 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <span className="inline-flex items-center gap-2">
              <KeyRound className="h-3.5 w-3.5 text-[#0369A1]" aria-hidden="true" />
              Local Demo Accounts (dev only)
            </span>
            {demoOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          {demoOpen && (
            <div className="space-y-1.5 border-t border-slate-200 p-3">
              <p className="px-1 text-[11px] text-slate-500">
                Seeded password: <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-800">CivicDev123!</code>
              </p>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {DEMO_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.email}
                    type="button"
                    onClick={() => {
                      setEmail(acc.email);
                      setPassword('CivicDev123!');
                      setOrgSlug(acc.email.includes('metro-city') ? 'metro-city' : '');
                    }}
                    className="rounded-lg border border-slate-200 px-3 py-2 text-left transition hover:border-[#0369A1] hover:bg-sky-50"
                  >
                    <p className="text-xs font-bold text-[#0F172A]">{acc.label}</p>
                    <p className="truncate text-[11px] text-slate-500">{acc.desc}</p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </AuthSplitLayout>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();

  const [organisationName, setOrganisationName] = useState('');
  const [organisationSlug, setOrganisationSlug] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const handleNameChange = (val: string) => {
    setOrganisationName(val);
    if (!organisationSlug || organisationSlug === slugify(organisationName)) {
      setOrganisationSlug(slugify(val));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await register({
        organisationName: organisationName.trim(),
        organisationSlug: organisationSlug.trim().toLowerCase(),
        fullName: fullName.trim(),
        email: email.trim(),
        password,
      });
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthSplitLayout
      title="Register an organisation"
      subtitle="Create a demo tenant with initial Org Admin access."
    >
      {error !== null && <ErrorBanner error={error} />}

      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <Field id="reg-org-name" label="Organisation name" required>
          <Input
            id="reg-org-name"
            required
            minLength={2}
            maxLength={120}
            value={organisationName}
            onChange={(e) => handleNameChange(e.target.value)}
            placeholder="Oakridge Public Works"
          />
        </Field>

        <Field
          id="reg-org-slug"
          label="Organisation slug"
          hint="Lowercase letters, numbers, and hyphens only."
          required
        >
          <Input
            id="reg-org-slug"
            required
            pattern="[a-z0-9-]+"
            value={organisationSlug}
            onChange={(e) => setOrganisationSlug(e.target.value.toLowerCase())}
            placeholder="oakridge-works"
          />
        </Field>

        <Field id="reg-name" label="Your full name" required>
          <Input
            id="reg-name"
            required
            autoComplete="name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Jordan Patel"
          />
        </Field>

        <Field id="reg-email" label="Work email" required>
          <Input
            id="reg-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@oakridge.example"
          />
        </Field>

        <Field id="reg-password" label="Password" hint="Minimum 10 characters." required>
          <Input
            id="reg-password"
            type="password"
            required
            minLength={10}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>

        <Button type="submit" loading={submitting} className="w-full" size="lg">
          Create organisation
        </Button>
      </form>

      <p className="text-center text-sm text-slate-600">
        Already have an account?{' '}
        <Link to="/login" className="font-bold text-[#0369A1] hover:underline">
          Sign in
        </Link>
      </p>
    </AuthSplitLayout>
  );
}

export function InviteAcceptPage() {
  const { token = '' } = useParams();
  const { refreshSession } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [preview, setPreview] = useState<{
    email: string;
    role: string;
    organisationName: string;
    expired: boolean;
    accepted: boolean;
  } | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;
    void api
      .get<{
        email: string;
        role: string;
        organisationName: string;
        expired: boolean;
        accepted: boolean;
      }>(`/auth/invitations/${encodeURIComponent(token)}`, undefined, { skipAuthRefresh: true })
      .then((data) => {
        if (active) setPreview(data);
      })
      .catch((err) => {
        if (active) {
          setPreviewErr(err instanceof Error ? err.message : 'Invitation link is invalid.');
        }
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await api.post(
        '/auth/invitations/accept',
        { token, fullName: fullName.trim(), password },
        { skipAuthRefresh: true },
      );
      const session = await refreshSession();
      navigate(roleHomePath(session?.membership?.role, session?.user.platformRole), { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err
          : new ApiError({ status: 400, code: 'INVITE_ERROR', message: 'Could not accept invitation.', requestId: null }),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthSplitLayout
      title="Accept invitation"
      subtitle={
        preview
          ? `Join ${preview.organisationName} as ${formatRole(preview.role as never)}.`
          : 'Set your name and password to join your CivicOps organisation.'
      }
    >
      {preview && (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-950">
          <p className="font-bold">
            Invited email: {preview.email} · Role: {formatRole(preview.role as never)}
          </p>
          {preview.expired && (
            <p className="mt-1 font-bold text-[#DC2626]">This invitation has expired.</p>
          )}
          {preview.accepted && (
            <p className="mt-1 font-bold text-amber-800">This invitation has already been accepted.</p>
          )}
        </div>
      )}
      {previewErr && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-900">
          {previewErr}
        </div>
      )}
      {error !== null && <ErrorBanner error={error} />}

      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <Field id="inv-name" label="Full name" required>
          <Input
            id="inv-name"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
          />
        </Field>
        <Field id="inv-password" label="Create password" hint="Minimum 10 characters." required>
          <Input
            id="inv-password"
            type="password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Button
          type="submit"
          loading={submitting}
          disabled={Boolean(preview?.expired || preview?.accepted || previewErr)}
          className="w-full"
          size="lg"
        >
          Accept &amp; sign in
        </Button>
      </form>
    </AuthSplitLayout>
  );
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}
