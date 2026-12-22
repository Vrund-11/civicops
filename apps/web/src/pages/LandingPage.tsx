import { Navigate, Link } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FilePlus2,
  Lamp,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { roleHomePath } from '../lib/format';
import { BrandMark } from '../components/AppShell';

export function LandingPage() {
  const { session, loading, role } = useAuth();

  if (!loading && session) {
    return <Navigate to={roleHomePath(role, session.user.platformRole)} replace />;
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#020617]">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
          <Link to="/" className="shrink-0">
            <BrandMark />
          </Link>
          <div className="flex items-center gap-3">
            <Link
              to="/login"
              className="inline-flex min-h-[40px] items-center rounded-lg px-3.5 text-sm font-bold text-[#0F172A] transition hover:bg-slate-100"
            >
              Sign in
            </Link>
            <Link
              to="/register"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#0369A1] px-4 text-sm font-bold text-white transition hover:bg-[#075985]"
            >
              Set up organisation
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main id="main-content">
        {/* Hero */}
        <section className="flex min-h-[calc(100vh-4rem)] items-center border-b border-slate-200 bg-white">
          <div className="mx-auto grid w-full max-w-6xl gap-12 px-5 py-14 sm:px-8 lg:grid-cols-12 lg:items-center lg:py-20">
            <div className="animate-enter space-y-6 lg:col-span-6">
              <p className="inline-flex items-center gap-2 rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-bold uppercase tracking-wide text-[#0369A1]">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Municipal Issue Operations
              </p>

              <h1 className="text-4xl leading-[1.1] font-bold tracking-tight text-[#0F172A] sm:text-5xl">
                Every public issue tracked from first report to verified repair.
              </h1>

              <p className="max-w-xl text-base leading-relaxed text-slate-600 sm:text-lg">
                CivicOps gives cities and campuses one shared ledger for citizen reporting,
                human-reviewed triage, scored field dispatch, photo verification, and SLA oversight.
              </p>

              <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center">
                <Link
                  to="/login"
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg bg-[#0369A1] px-6 text-base font-bold text-white shadow-xs transition hover:-translate-y-0.5 hover:bg-[#075985]"
                >
                  Report an issue
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <Link
                  to="/register"
                  className="inline-flex min-h-[48px] items-center justify-center rounded-lg border-2 border-[#0F172A] bg-transparent px-6 text-base font-bold text-[#0F172A] transition hover:bg-slate-50"
                >
                  Launch demo workspace
                </Link>
              </div>
            </div>

            {/* Live HTML app-frame preview */}
            <div className="animate-enter lg:col-span-6">
              <div className="overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-[0_20px_50px_rgba(15,23,42,0.12)]">
                {/* Frame chrome */}
                <div className="flex items-center justify-between border-b border-slate-200 bg-[#0F172A] px-5 py-3 text-white">
                  <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" aria-hidden="true" />
                    <span className="tabular-nums text-xs font-bold tracking-wide text-slate-200">
                      CIV-2026-000042
                    </span>
                  </div>
                  <span className="rounded-full bg-sky-500/20 px-2.5 py-0.5 text-[11px] font-bold text-sky-200">
                    North District · Lighting
                  </span>
                </div>

                <div className="space-y-5 p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs font-bold text-[#0369A1]">
                        <Lamp className="h-4 w-4" aria-hidden="true" />
                        <span>Streetlight</span>
                      </div>
                      <h2 className="text-lg font-bold text-[#0F172A]">
                        Streetlight out near Oak &amp; 4th crosswalk
                      </h2>
                      <p className="flex items-center gap-1.5 text-xs text-slate-600">
                        <MapPin className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                        Oak Ave &amp; 4th St crosswalk, North Gate
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-md border border-rose-700 bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-900">
                        <ShieldAlert className="h-3 w-3 text-[#DC2626]" aria-hidden="true" />
                        Safety critical
                      </span>
                      <span className="tabular-nums inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-950">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        3h 40m left
                      </span>
                    </div>
                  </div>

                  {/* Scored dispatch bar */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex items-center justify-between text-xs font-bold text-[#0F172A]">
                      <span>Recommended crew match</span>
                      <span className="tabular-nums text-[#0369A1]">91 / 100</span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600">
                      Priya Lighting Tech · 0.4 km away · 1 active task
                    </p>
                    <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
                      <div>
                        <div className="flex justify-between text-slate-600">
                          <span>Zone</span>
                          <span className="tabular-nums font-bold text-slate-900">25</span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-200">
                          <div className="h-full w-full rounded-full bg-[#0369A1]" />
                        </div>
                      </div>
                      <div>
                        <div className="flex justify-between text-slate-600">
                          <span>Capacity</span>
                          <span className="tabular-nums font-bold text-slate-900">20</span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-200">
                          <div className="h-full w-4/5 rounded-full bg-[#0F172A]" />
                        </div>
                      </div>
                      <div>
                        <div className="flex justify-between text-slate-600">
                          <span>Skill</span>
                          <span className="tabular-nums font-bold text-slate-900">15</span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-200">
                          <div className="h-full w-3/4 rounded-full bg-emerald-700" />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Dispatch timeline */}
                  <ol className="space-y-3 border-l-2 border-slate-200 pl-4 text-xs">
                    <li className="relative">
                      <span className="absolute -left-[21px] top-0.5 h-2.5 w-2.5 rounded-full bg-slate-400 ring-4 ring-white" />
                      <p className="font-bold text-[#0F172A]">Reported by citizen</p>
                      <p className="text-slate-500">Initial photo attached · Duplicate check clear</p>
                    </li>
                    <li className="relative">
                      <span className="absolute -left-[21px] top-0.5 h-2.5 w-2.5 rounded-full bg-[#0369A1] ring-4 ring-white" />
                      <p className="font-bold text-[#0F172A]">Triaged &amp; flagged safety critical</p>
                      <p className="text-slate-500">Officer confirmed school crosswalk · High SLA</p>
                    </li>
                    <li className="relative">
                      <span className="absolute -left-[21px] top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-600 ring-4 ring-white" />
                      <p className="font-bold text-[#0F172A]">Atomic assignment locked</p>
                      <p className="text-slate-500">Awaiting worker acceptance &amp; evening photo proof</p>
                    </li>
                  </ol>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 3-step workflow */}
        <section className="mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-20">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-bold tracking-tight text-[#0F172A] sm:text-3xl">
              Three accountable stages from street report to sign-off
            </h2>
            <p className="mt-2 text-sm text-slate-600 sm:text-base">
              Built with optimistic locking, idempotent dispatch, separation of duties, and an
              immutable audit trail.
            </p>
          </div>

          <div className="mt-10 grid gap-6 md:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-6 transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-sky-50 text-[#0369A1]">
                <FilePlus2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-lg font-bold text-[#0F172A]">1. Report with location</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Citizens drop an OpenStreetMap pin or submit by street address with keyboard
                coordinates and photo evidence — even when map tiles are offline.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6 transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-[#0F172A]">
                <ClipboardCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-lg font-bold text-[#0F172A]">2. Triage &amp; dispatch</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Officers review transparent rule or AI suggestions, merge nearby duplicates, and
                atomically assign the highest-scoring eligible crew member.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6 transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                <UserCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-lg font-bold text-[#0F172A]">3. Verify before closing</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Field crews upload completion photos on mobile. Supervisors compare before and after
                evidence under strict separation of duties.
              </p>
            </div>
          </div>

          <div className="mt-10 grid gap-4 rounded-xl border border-slate-200 bg-[#0F172A] px-6 py-5 text-white sm:grid-cols-3 sm:divide-x sm:divide-slate-700">
            <div className="flex items-center gap-3 sm:pr-4">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
              <div>
                <p className="text-sm font-bold">WCAG 2.1 AA</p>
                <p className="text-xs text-slate-300">High contrast &amp; keyboard accessible</p>
              </div>
            </div>
            <div className="flex items-center gap-3 sm:px-4">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
              <div>
                <p className="text-sm font-bold">Live SSE + 15s fallback</p>
                <p className="text-xs text-slate-300">Real-time queues across roles</p>
              </div>
            </div>
            <div className="flex items-center gap-3 sm:pl-4">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
              <div>
                <p className="text-sm font-bold">Multi-tenant isolation</p>
                <p className="text-xs text-slate-300">Scoped departments, zones &amp; SLAs</p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-2 px-5 py-6 text-xs text-slate-500 sm:flex-row sm:items-center sm:px-8">
          <p>CivicOps — Open civic operations workspace.</p>
          <p>Maps &copy; OpenStreetMap contributors.</p>
        </div>
      </footer>
    </div>
  );
}
