import { useEffect, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  Copy,
  Eye,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  UserPlus,
} from 'lucide-react';
import {
  CATEGORY_VALUES,
  ROLE_VALUES,
  type OrgRole,
  type OrgSettings,
  type ReportCategory,
} from '@civicops/contracts';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useCurrentOrg, useDepartments, useZones } from '../lib/queries';
import type {
  Department,
  DlqJob,
  InvitationSummary,
  OrgMember,
  OrganisationSummary,
  PaginatedResponse,
  Zone,
} from '../lib/types';
import { cn, formatCategory, formatDateTime, formatRole } from '../lib/format';
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  useToast,
} from '../components/ui';

/* ---------- Departments ---------- */
export function AdminDepartmentsPage() {
  const { role } = useAuth();
  const isAdmin = role === 'org_admin';
  const queryClient = useQueryClient();
  const { push } = useToast();
  const query = useDepartments();
  const [open, setOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<Department | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [categories, setCategories] = useState<ReportCategory[]>(['streetlight']);
  const [keywordsText, setKeywordsText] = useState('');
  const [active, setActive] = useState(true);
  const [lowH, setLowH] = useState(168);
  const [medH, setMedH] = useState(72);
  const [highH, setHighH] = useState(24);
  const [critH, setCritH] = useState(6);
  const [saving, setSaving] = useState(false);

  const toggleCat = (cat: ReportCategory) => {
    setCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  };

  const openCreateDept = () => {
    setEditingDept(null);
    setName('');
    setCode('');
    setCategories(['streetlight']);
    setKeywordsText('');
    setActive(true);
    setLowH(168);
    setMedH(72);
    setHighH(24);
    setCritH(6);
    setOpen(true);
  };

  const openEditDept = (d: Department) => {
    const sla = d.slaRules ?? d.slaRulesJson;
    const catRules = d.categoryRules ?? d.categoryRulesJson;
    setEditingDept(d);
    setName(d.name);
    setCode(d.code);
    setCategories(catRules?.categories ?? []);
    setKeywordsText((catRules?.keywords ?? []).join(', '));
    setActive(d.active);
    setLowH(sla?.low_hours ?? 168);
    setMedH(sla?.medium_hours ?? 72);
    setHighH(sla?.high_hours ?? 24);
    setCritH(sla?.critical_hours ?? 6);
    setOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const keywords = keywordsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const slaRules = {
      low_hours: lowH,
      medium_hours: medH,
      high_hours: highH,
      critical_hours: critH,
    };

    try {
      if (editingDept) {
        const payload = isAdmin
          ? {
              name: name.trim(),
              code: code.trim().toUpperCase(),
              active,
              categoryRules: { categories, keywords },
              slaRules,
            }
          : { slaRules };
        await api.patch(`/departments/${editingDept.id}`, payload);
        push({ tone: 'success', title: 'Department updated' });
      } else {
        await api.post('/departments', {
          name: name.trim(),
          code: code.trim().toUpperCase(),
          categoryRules: { categories, keywords },
          slaRules,
        });
        push({ tone: 'success', title: 'Department created' });
      }
      setOpen(false);
      setEditingDept(null);
      await queryClient.invalidateQueries({ queryKey: ['departments'] });
    } catch (err) {
      push({
        tone: 'error',
        title: editingDept ? 'Update failed' : 'Create failed',
        description: err instanceof Error ? err.message : 'Unable to save department.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (dept: Department) => {
    try {
      await api.delete(`/departments/${dept.id}`);
      push({ tone: 'success', title: `Removed ${dept.name}` });
      await queryClient.invalidateQueries({ queryKey: ['departments'] });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Department may still have active reports.',
      });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Departments"
        description={
          isAdmin
            ? 'Configure routing categories, keywords, active state, and priority SLA hour targets.'
            : 'Review departments and adjust priority SLA hour targets.'
        }
        actions={
          isAdmin ? (
            <Button onClick={openCreateDept}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add department
            </Button>
          ) : undefined
        }
      />

      {query.isError && <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />}

      {query.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (query.data ?? []).length === 0 ? (
        <EmptyState
          icon={<Building2 className="h-6 w-6" />}
          title="No departments yet"
          description="Create departments so reports can route cleanly with SLA deadlines."
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">Department</th>
                  <th className="px-4 py-3">Code</th>
                  <th className="px-4 py-3">Categories &amp; Keywords</th>
                  <th className="px-4 py-3">SLA (L / M / H / C)</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {(query.data ?? []).map((d) => {
                  const sla = d.slaRules ?? d.slaRulesJson;
                  const catRules = d.categoryRules ?? d.categoryRulesJson;
                  const cats = catRules?.categories ?? [];
                  const kws = catRules?.keywords ?? [];
                  return (
                    <tr key={d.id}>
                      <td className="px-4 py-3 font-bold text-[#0F172A]">{d.name}</td>
                      <td className="tabular-nums px-4 py-3 text-xs font-bold text-slate-600">{d.code}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {cats.map((c) => (
                            <span
                              key={c}
                              className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700"
                            >
                              {formatCategory(c)}
                            </span>
                          ))}
                        </div>
                        {kws.length > 0 && (
                          <p className="mt-1 text-[11px] text-slate-500">
                            Keywords: {kws.join(', ')}
                          </p>
                        )}
                      </td>
                      <td className="tabular-nums px-4 py-3 text-xs text-slate-700 whitespace-nowrap">
                        {sla
                          ? `${sla.low_hours}h / ${sla.medium_hours}h / ${sla.high_hours}h / ${sla.critical_hours}h`
                          : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={cn(
                            'rounded-full border px-2.5 py-0.5 text-xs font-bold',
                            d.active
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'border-slate-200 bg-slate-100 text-slate-600',
                          )}
                        >
                          {d.active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex gap-1.5">
                          <Button size="sm" variant="outline" onClick={() => openEditDept(d)}>
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            {isAdmin ? 'Edit' : 'Edit SLA'}
                          </Button>
                          {isAdmin && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-[#DC2626] hover:bg-rose-50"
                              onClick={() => void handleDelete(d)}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Delete
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={
          editingDept
            ? isAdmin
              ? `Edit ${editingDept.name}`
              : `Edit SLA · ${editingDept.name}`
            : 'Create department'
        }
      >
        <form onSubmit={handleSave} className="space-y-4">
          {(!editingDept || isAdmin) && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="dp-name" label="Name" required>
                  <Input id="dp-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Street Lighting" />
                </Field>
                <Field id="dp-code" label="Code" required hint="Uppercase letters, digits, _">
                  <Input
                    id="dp-code"
                    required
                    pattern="[A-Z0-9_]+"
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                    placeholder="LIGHTING"
                  />
                </Field>
              </div>
              <div>
                <p className="mb-2 text-sm font-bold text-[#0F172A]">Handled categories</p>
                <div className="flex flex-wrap gap-2">
                  {CATEGORY_VALUES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={categories.includes(c)}
                      onClick={() => toggleCat(c)}
                      className={cn(
                        'rounded-full border px-3 py-1 text-xs font-bold',
                        categories.includes(c)
                          ? 'border-[#0369A1] bg-sky-50 text-[#0369A1]'
                          : 'border-slate-300 bg-white text-slate-700',
                      )}
                    >
                      {formatCategory(c)}
                    </button>
                  ))}
                </div>
              </div>
              <Field id="dp-kw" label="Routing keywords (comma-separated)" hint="Used for rule-based triage matching">
                <Input
                  id="dp-kw"
                  value={keywordsText}
                  onChange={(e) => setKeywordsText(e.target.value)}
                  placeholder="lamp, light, pole, dark"
                />
              </Field>
              {editingDept && (
                <label className="flex min-h-[40px] items-center gap-2 text-sm font-bold text-[#0F172A]">
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={(e) => setActive(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  Department active
                </label>
              )}
            </>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field id="sla-l" label="Low (h)"><Input id="sla-l" type="number" min={1} max={720} value={lowH} onChange={(e) => setLowH(Number(e.target.value))} /></Field>
            <Field id="sla-m" label="Med (h)"><Input id="sla-m" type="number" min={1} max={720} value={medH} onChange={(e) => setMedH(Number(e.target.value))} /></Field>
            <Field id="sla-h" label="High (h)"><Input id="sla-h" type="number" min={1} max={720} value={highH} onChange={(e) => setHighH(Number(e.target.value))} /></Field>
            <Field id="sla-c" label="Crit (h)"><Input id="sla-c" type="number" min={1} max={720} value={critH} onChange={(e) => setCritH(Number(e.target.value))} /></Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>{editingDept ? 'Save changes' : 'Create'}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

/* ---------- Zones ---------- */
export function AdminZonesPage() {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const query = useZones();
  const [open, setOpen] = useState(false);
  const [editingZone, setEditingZone] = useState<Zone | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [active, setActive] = useState(true);
  const [minLat, setMinLat] = useState('12.95');
  const [maxLat, setMaxLat] = useState('12.99');
  const [minLng, setMinLng] = useState('77.57');
  const [maxLng, setMaxLng] = useState('77.61');
  const [saving, setSaving] = useState(false);

  const openCreateZone = () => {
    setEditingZone(null);
    setName('');
    setCode('');
    setActive(true);
    setMinLat('12.95');
    setMaxLat('12.99');
    setMinLng('77.57');
    setMaxLng('77.61');
    setOpen(true);
  };

  const openEditZone = (z: Zone) => {
    setEditingZone(z);
    setName(z.name);
    setCode(z.code);
    setActive(z.active);
    setMinLat(String(z.minLat));
    setMaxLat(String(z.maxLat));
    setMinLng(String(z.minLng));
    setMaxLng(String(z.maxLng));
    setOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const sLat = Number(minLat);
    const nLat = Number(maxLat);
    const wLng = Number(minLng);
    const eLng = Number(maxLng);
    if (!Number.isFinite(sLat) || !Number.isFinite(nLat) || !Number.isFinite(wLng) || !Number.isFinite(eLng) || sLat > nLat || wLng > eLng) {
      push({ tone: 'error', title: 'Invalid bounding box coordinates' });
      return;
    }
    const boundaryGeometry = {
      type: 'Polygon',
      coordinates: [
        [
          [wLng, sLat],
          [eLng, sLat],
          [eLng, nLat],
          [wLng, nLat],
          [wLng, sLat],
        ],
      ],
    };

    setSaving(true);
    try {
      if (editingZone) {
        await api.patch(`/zones/${editingZone.id}`, {
          name: name.trim(),
          code: code.trim().toUpperCase(),
          active,
          boundaryGeometry,
        });
        push({ tone: 'success', title: 'Zone updated' });
      } else {
        await api.post('/zones', {
          name: name.trim(),
          code: code.trim().toUpperCase(),
          minLat: sLat,
          maxLat: nLat,
          minLng: wLng,
          maxLng: eLng,
          centroidLat: (sLat + nLat) / 2,
          centroidLng: (wLng + eLng) / 2,
          boundaryGeometry,
        });
        push({ tone: 'success', title: 'Zone created' });
      }
      setOpen(false);
      setEditingZone(null);
      await queryClient.invalidateQueries({ queryKey: ['zones'] });
    } catch (err) {
      push({
        tone: 'error',
        title: editingZone ? 'Update failed' : 'Create failed',
        description: err instanceof Error ? err.message : 'Unable to save zone.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (z: Zone) => {
    try {
      await api.delete(`/zones/${z.id}`);
      push({ tone: 'success', title: `Removed ${z.name}` });
      await queryClient.invalidateQueries({ queryKey: ['zones'] });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Zone may still be referenced.',
      });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Geographic zones"
        description="Manage bounding boxes and districts used for automatic dispatch scoring."
        actions={
          <Button onClick={openCreateZone}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add zone
          </Button>
        }
      />

      {query.isError && <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />}

      {query.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">Zone</th>
                  <th className="px-4 py-3">Code</th>
                  <th className="px-4 py-3">Bounding box (Lat / Lng)</th>
                  <th className="px-4 py-3">Centroid</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {(query.data ?? []).map((z) => (
                  <tr key={z.id}>
                    <td className="px-4 py-3 font-bold text-[#0F172A]">{z.name}</td>
                    <td className="tabular-nums px-4 py-3 text-xs font-bold text-slate-600">{z.code}</td>
                    <td className="tabular-nums px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                      [{z.minLat.toFixed(3)}, {z.minLng.toFixed(3)}] → [{z.maxLat.toFixed(3)}, {z.maxLng.toFixed(3)}]
                    </td>
                    <td className="tabular-nums px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                      {z.centroidLat.toFixed(4)}, {z.centroidLng.toFixed(4)}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          'rounded-full border px-2.5 py-0.5 text-xs font-bold',
                          z.active
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-slate-200 bg-slate-100 text-slate-600',
                        )}
                      >
                        {z.active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex gap-1.5">
                        <Button size="sm" variant="outline" onClick={() => openEditZone(z)}>
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-[#DC2626] hover:bg-rose-50"
                          onClick={() => void handleDelete(z)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={editingZone ? `Edit ${editingZone.name}` : 'Create zone'}>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="zn-name" label="Zone name" required>
              <Input id="zn-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="East Harbor" />
            </Field>
            <Field id="zn-code" label="Code" required>
              <Input id="zn-code" required value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="EAST-01" />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field id="zn-minlat" label="Min Lat" required><Input id="zn-minlat" type="number" step="0.0001" value={minLat} onChange={(e) => setMinLat(e.target.value)} /></Field>
            <Field id="zn-maxlat" label="Max Lat" required><Input id="zn-maxlat" type="number" step="0.0001" value={maxLat} onChange={(e) => setMaxLat(e.target.value)} /></Field>
            <Field id="zn-minlng" label="Min Lng" required><Input id="zn-minlng" type="number" step="0.0001" value={minLng} onChange={(e) => setMinLng(e.target.value)} /></Field>
            <Field id="zn-maxlng" label="Max Lng" required><Input id="zn-maxlng" type="number" step="0.0001" value={maxLng} onChange={(e) => setMaxLng(e.target.value)} /></Field>
          </div>
          {editingZone && (
            <label className="flex min-h-[40px] items-center gap-2 text-sm font-bold text-[#0F172A]">
              <input
                type="checkbox"
                checked={active}
                onChange={(e) => setActive(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              Zone active
            </label>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>{editingZone ? 'Save changes' : 'Create zone'}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

/* ---------- Users & Crews ---------- */
export function AdminUsersPage() {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const deptsQuery = useDepartments();
  const zonesQuery = useZones();

  const [roleFilter, setRoleFilter] = useState<'' | OrgRole>('');
  const [deptFilter, setDeptFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'inactive' | 'suspended'>('');

  const usersQuery = useInfiniteQuery({
    queryKey: ['admin', 'users', roleFilter, deptFilter, statusFilter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<PaginatedResponse<OrgMember>>('/users', {
        role: roleFilter || undefined,
        departmentId: deptFilter || undefined,
        status: statusFilter || undefined,
        limit: 50,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => (last.page.hasMore ? (last.page.nextCursor ?? undefined) : undefined),
  });

  const invitationsQuery = useQuery({
    queryKey: ['admin', 'invitations'],
    queryFn: async () => {
      const res = await api.get<{ data: InvitationSummary[] }>('/users/invitations');
      return res.data;
    },
  });

  const [inviteOpen, setInviteOpen] = useState(false);
  const [invEmail, setInvEmail] = useState('');
  const [invRole, setInvRole] = useState<OrgRole>('officer');
  const [invDept, setInvDept] = useState('');
  const [invZone, setInvZone] = useState('');
  const [lastInviteLink, setLastInviteLink] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [editing, setEditing] = useState<OrgMember | null>(null);
  const [editRole, setEditRole] = useState<OrgRole>('officer');
  const [editDept, setEditDept] = useState('');
  const [editZone, setEditZone] = useState('');
  const [editStatus, setEditStatus] = useState<'active' | 'inactive' | 'suspended'>('active');

  const [workerEdit, setWorkerEdit] = useState<OrgMember | null>(null);
  const [wpSkills, setWpSkills] = useState('');
  const [wpMaxTasks, setWpMaxTasks] = useState(5);
  const [wpHomeZone, setWpHomeZone] = useState('');
  const [wpAvailable, setWpAvailable] = useState(true);
  const [wpNotes, setWpNotes] = useState('');

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const created = await api.post<InvitationSummary>('/users/invite', {
        email: invEmail.trim(),
        role: invRole,
        departmentId: invDept || undefined,
        zoneId: invZone || undefined,
      });
      push({ tone: 'success', title: 'Invitation sent', description: invEmail });
      setLastInviteLink(created.invitePath ? `${window.location.origin}${created.invitePath}` : null);
      setInviteOpen(false);
      setInvEmail('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'invitations'] }),
      ]);
    } catch (err) {
      push({
        tone: 'error',
        title: 'Invite failed',
        description: err instanceof Error ? err.message : 'Unable to send invite.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      await api.patch(`/users/${editing.userId}/membership`, {
        role: editRole,
        departmentId: editDept || null,
        zoneId: editZone || null,
        status: editStatus,
      });
      push({ tone: 'success', title: 'Membership updated' });
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Update failed',
        description: err instanceof Error ? err.message : 'Unable to update user.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveWorkerProfile = async () => {
    if (!workerEdit) return;
    setSaving(true);
    try {
      const skills = wpSkills
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await api.patch(`/workers/${workerEdit.userId}/profile`, {
        skills,
        maxActiveTasks: wpMaxTasks,
        homeZoneId: wpHomeZone || null,
        available: wpAvailable,
        shiftNotes: wpNotes.trim() || null,
      });
      push({ tone: 'success', title: 'Worker profile updated' });
      setWorkerEdit(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
        queryClient.invalidateQueries({ queryKey: ['workers'] }),
      ]);
    } catch (err) {
      push({
        tone: 'error',
        title: 'Update failed',
        description: err instanceof Error ? err.message : 'Unable to update worker profile.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleResendInvite = async (inv: InvitationSummary) => {
    try {
      const res = await api.post<{ invitePath?: string }>(`/users/invitations/${inv.id}/resend`);
      if (res.invitePath) {
        setLastInviteLink(`${window.location.origin}${res.invitePath}`);
      }
      push({ tone: 'success', title: `Resent invitation to ${inv.email}` });
      await queryClient.invalidateQueries({ queryKey: ['admin', 'invitations'] });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Resend failed',
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleRevokeInvite = async (inv: InvitationSummary) => {
    try {
      await api.delete(`/users/invitations/${inv.id}`);
      push({ tone: 'success', title: `Revoked invitation for ${inv.email}` });
      await queryClient.invalidateQueries({ queryKey: ['admin', 'invitations'] });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Revoke failed',
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const members = usersQuery.data?.pages.flatMap((p) => p.data) ?? [];
  const invitations = invitationsQuery.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Users & crews"
        description="Invite staff or citizens, manage roles, departments, zones, and worker skills/capacity."
        actions={
          <Button onClick={() => setInviteOpen(true)}>
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            Invite user
          </Button>
        }
      />

      {lastInviteLink && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-950">
          <div className="min-w-0">
            <span className="font-bold">Dev invite link: </span>
            <code className="break-all font-mono">{lastInviteLink}</code>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void navigator.clipboard?.writeText(lastInviteLink);
              push({ tone: 'success', title: 'Invite link copied' });
            }}
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            Copy link
          </Button>
        </div>
      )}

      <Card className="grid gap-3 p-3.5 sm:grid-cols-3">
        <Select
          aria-label="Filter users by role"
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value as '' | OrgRole)}
        >
          <option value="">All roles</option>
          {ROLE_VALUES.map((r) => (
            <option key={r} value={r}>{formatRole(r)}</option>
          ))}
        </Select>
        <Select
          aria-label="Filter users by department"
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
        >
          <option value="">All departments</option>
          {(deptsQuery.data ?? []).map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </Select>
        <Select
          aria-label="Filter users by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as '' | 'active' | 'inactive' | 'suspended')}
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="suspended">Suspended</option>
        </Select>
      </Card>

      {usersQuery.isError && <ErrorBanner error={usersQuery.error} onRetry={() => void usersQuery.refetch()} />}

      {usersQuery.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Department / Zone</th>
                  <th className="px-4 py-3">Worker Profile</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Edit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {members.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-3">
                      <p className="font-bold text-[#0F172A]">{m.fullName}</p>
                      <p className="text-xs text-slate-500">{m.email}</p>
                    </td>
                    <td className="px-4 py-3 font-bold text-slate-700">{formatRole(m.role)}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <p>{(deptsQuery.data ?? []).find((d) => d.id === m.departmentId)?.name ?? '—'}</p>
                      <p className="text-slate-400">{(zonesQuery.data ?? []).find((z) => z.id === m.zoneId)?.name ?? '—'}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {m.role === 'worker' && m.workerProfile ? (
                        <div>
                          <p className="tabular-nums font-bold text-[#0F172A]">
                            Cap {m.workerProfile.maxActiveTasks} · {m.workerProfile.available ? 'Available' : 'Paused'}
                          </p>
                          <p className="text-slate-500">
                            {m.workerProfile.skills.length > 0
                              ? m.workerProfile.skills.join(', ')
                              : 'No skills listed'}
                          </p>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          'rounded-full px-2.5 py-0.5 text-xs font-bold',
                          m.status === 'active'
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-slate-100 text-slate-700 border border-slate-200',
                        )}
                      >
                        {m.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex gap-1.5">
                        {m.role === 'worker' && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setWorkerEdit(m);
                              setWpSkills((m.workerProfile?.skills ?? []).join(', '));
                              setWpMaxTasks(m.workerProfile?.maxActiveTasks ?? 5);
                              setWpHomeZone(m.workerProfile?.homeZoneId ?? m.zoneId ?? '');
                              setWpAvailable(m.workerProfile?.available ?? true);
                              setWpNotes(m.workerProfile?.shiftNotes ?? '');
                            }}
                          >
                            Crew Profile
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditing(m);
                            setEditRole(m.role);
                            setEditDept(m.departmentId ?? '');
                            setEditZone(m.zoneId ?? '');
                            setEditStatus(m.status === 'invited' ? 'active' : m.status);
                          }}
                        >
                          Manage
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {usersQuery.hasNextPage && (
            <div className="border-t border-slate-200 bg-slate-50 p-3 text-center">
              <Button
                size="sm"
                variant="outline"
                loading={usersQuery.isFetchingNextPage}
                onClick={() => void usersQuery.fetchNextPage()}
              >
                Load more users
              </Button>
            </div>
          )}
        </Card>
      )}

      {invitations.length > 0 && (
        <Card className="overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-bold text-[#0F172A]">Invitations ({invitations.length})</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 font-bold uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Email</th>
                  <th className="px-4 py-2.5">Role</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Expires</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {invitations.map((inv) => (
                  <tr key={inv.id}>
                    <td className="px-4 py-2.5 font-bold text-[#0F172A]">{inv.email}</td>
                    <td className="px-4 py-2.5">{formatRole(inv.role)}</td>
                    <td className="px-4 py-2.5 capitalize">{inv.status}</td>
                    <td className="tabular-nums px-4 py-2.5 text-slate-500">
                      {formatDateTime(inv.expiresAt)}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {inv.status !== 'accepted' && (
                        <div className="inline-flex gap-1.5">
                          <Button size="sm" variant="outline" onClick={() => void handleResendInvite(inv)}>
                            Resend
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-[#DC2626]"
                            onClick={() => void handleRevokeInvite(inv)}
                          >
                            Revoke
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={inviteOpen} onClose={() => setInviteOpen(false)} title="Invite user">
        <form onSubmit={handleInvite} className="space-y-4">
          <Field id="in-email" label="Email" required>
            <Input id="in-email" type="email" required value={invEmail} onChange={(e) => setInvEmail(e.target.value)} placeholder="crew@metro-city.example" />
          </Field>
          <Field id="in-role" label="Role" required>
            <Select id="in-role" value={invRole} onChange={(e) => setInvRole(e.target.value as OrgRole)}>
              {ROLE_VALUES.map((r) => (
                <option key={r} value={r}>{formatRole(r)}</option>
              ))}
            </Select>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="in-dept" label="Department">
              <Select id="in-dept" value={invDept} onChange={(e) => setInvDept(e.target.value)}>
                <option value="">None</option>
                {(deptsQuery.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </Select>
            </Field>
            <Field id="in-zone" label="Zone">
              <Select id="in-zone" value={invZone} onChange={(e) => setInvZone(e.target.value)}>
                <option value="">None</option>
                {(zonesQuery.data ?? []).map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setInviteOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Send invite</Button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(editing)} onClose={() => setEditing(null)} title={`Edit ${editing?.fullName ?? ''}`}>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="ed-role" label="Role">
              <Select id="ed-role" value={editRole} onChange={(e) => setEditRole(e.target.value as OrgRole)}>
                {ROLE_VALUES.map((r) => (
                  <option key={r} value={r}>{formatRole(r)}</option>
                ))}
              </Select>
            </Field>
            <Field id="ed-status" label="Status">
              <Select id="ed-status" value={editStatus} onChange={(e) => setEditStatus(e.target.value as 'active' | 'inactive' | 'suspended')}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="suspended">Suspended</option>
              </Select>
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="ed-dept" label="Department">
              <Select id="ed-dept" value={editDept} onChange={(e) => setEditDept(e.target.value)}>
                <option value="">None</option>
                {(deptsQuery.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </Select>
            </Field>
            <Field id="ed-zone" label="Zone">
              <Select id="ed-zone" value={editZone} onChange={(e) => setEditZone(e.target.value)}>
                <option value="">None</option>
                {(zonesQuery.data ?? []).map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button loading={saving} onClick={() => void handleSaveEdit()}>Save changes</Button>
          </div>
        </div>
      </Modal>

      <Modal open={Boolean(workerEdit)} onClose={() => setWorkerEdit(null)} title={`Crew profile · ${workerEdit?.fullName ?? ''}`}>
        <div className="space-y-4">
          <Field id="wp-skills" label="Skills (comma-separated)" hint="Used for requiredSkill dispatch matching">
            <Input
              id="wp-skills"
              value={wpSkills}
              onChange={(e) => setWpSkills(e.target.value)}
              placeholder="electrical, streetlight, wiring"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="wp-cap" label="Max active tasks (1–50)">
              <Input
                id="wp-cap"
                type="number"
                min={1}
                max={50}
                value={wpMaxTasks}
                onChange={(e) => setWpMaxTasks(Number(e.target.value))}
              />
            </Field>
            <Field id="wp-zone" label="Home zone">
              <Select id="wp-zone" value={wpHomeZone} onChange={(e) => setWpHomeZone(e.target.value)}>
                <option value="">None</option>
                {(zonesQuery.data ?? []).map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field id="wp-notes" label="Shift notes">
            <Input
              id="wp-notes"
              value={wpNotes}
              onChange={(e) => setWpNotes(e.target.value)}
              placeholder="Day shift 08:00–17:00"
            />
          </Field>
          <label className="flex min-h-[40px] items-center gap-2 text-sm font-bold text-[#0F172A]">
            <input
              type="checkbox"
              checked={wpAvailable}
              onChange={(e) => setWpAvailable(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            Available for auto-dispatch
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setWorkerEdit(null)}>Cancel</Button>
            <Button loading={saving} onClick={() => void handleSaveWorkerProfile()}>Save crew profile</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ---------- Org Settings ---------- */
export function AdminSettingsPage() {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const orgQuery = useCurrentOrg();

  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [settings, setSettings] = useState<OrgSettings>({
    reopen_window_days: 7,
    max_reopens: 2,
    require_completion_evidence: true,
    public_report_feed_enabled: false,
    duplicate_radius_meters: 150,
    duplicate_window_days: 14,
    auto_assign_min_score: 30,
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!orgQuery.data) return;
    setName(orgQuery.data.name);
    setTimezone(orgQuery.data.timezone);
    const s = orgQuery.data.settings ?? orgQuery.data.settingsJson;
    if (s) setSettings((prev) => ({ ...prev, ...s }));
  }, [orgQuery.data]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.patch('/organisations/current', { name, timezone, settings });
      push({ tone: 'success', title: 'Organisation policies updated' });
      await queryClient.invalidateQueries({ queryKey: ['organisation', 'current'] });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Save failed',
        description: err instanceof Error ? err.message : 'Unable to save settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Organisation policies"
        description="Control reopen windows, evidence enforcement, duplicate radius, and auto-assign thresholds."
      />
      {orgQuery.isError && <ErrorBanner error={orgQuery.error} onRetry={() => void orgQuery.refetch()} />}
      {orgQuery.isLoading ? (
        <Skeleton className="h-80 w-full" />
      ) : (
        <Card className="p-6">
          <form onSubmit={handleSave} className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="st-name" label="Organisation name" required>
                <Input id="st-name" required value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field id="st-tz" label="Timezone" required>
                <Input id="st-tz" required value={timezone} onChange={(e) => setTimezone(e.target.value)} />
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="st-rw" label="Reopen window (days)">
                <Input
                  id="st-rw"
                  type="number"
                  min={1}
                  max={90}
                  value={settings.reopen_window_days}
                  onChange={(e) => setSettings((s) => ({ ...s, reopen_window_days: Number(e.target.value) }))}
                />
              </Field>
              <Field id="st-mr" label="Max reopens">
                <Input
                  id="st-mr"
                  type="number"
                  min={0}
                  max={10}
                  value={settings.max_reopens}
                  onChange={(e) => setSettings((s) => ({ ...s, max_reopens: Number(e.target.value) }))}
                />
              </Field>
              <Field id="st-dr" label="Duplicate radius (meters)">
                <Input
                  id="st-dr"
                  type="number"
                  min={10}
                  max={5000}
                  value={settings.duplicate_radius_meters}
                  onChange={(e) => setSettings((s) => ({ ...s, duplicate_radius_meters: Number(e.target.value) }))}
                />
              </Field>
              <Field id="st-dw" label="Duplicate window (days)">
                <Input
                  id="st-dw"
                  type="number"
                  min={1}
                  max={90}
                  value={settings.duplicate_window_days}
                  onChange={(e) => setSettings((s) => ({ ...s, duplicate_window_days: Number(e.target.value) }))}
                />
              </Field>
              <Field id="st-ms" label="Auto-assign min score (0–100)">
                <Input
                  id="st-ms"
                  type="number"
                  min={0}
                  max={100}
                  value={settings.auto_assign_min_score}
                  onChange={(e) => setSettings((s) => ({ ...s, auto_assign_min_score: Number(e.target.value) }))}
                />
              </Field>
            </div>

            <div className="space-y-3 border-t border-slate-200 pt-4">
              <label className="flex min-h-[44px] items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 py-3">
                <div>
                  <p className="text-sm font-bold text-[#0F172A]">Require completion evidence photo</p>
                  <p className="text-xs text-slate-500">Workers must attach a verified photo before completing a task</p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.require_completion_evidence}
                  onChange={(e) => setSettings((s) => ({ ...s, require_completion_evidence: e.target.checked }))}
                  className="h-5 w-5 rounded border-slate-300 text-[#0369A1]"
                />
              </label>

              <label className="flex min-h-[44px] items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 py-3">
                <div>
                  <p className="text-sm font-bold text-[#0F172A]">Enable public anonymized feed</p>
                  <p className="text-xs text-slate-500">Allow residents to browse resolved issues without personal data</p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.public_report_feed_enabled}
                  onChange={(e) => setSettings((s) => ({ ...s, public_report_feed_enabled: e.target.checked }))}
                  className="h-5 w-5 rounded border-slate-300 text-[#0369A1]"
                />
              </label>
            </div>

            <div className="flex justify-end">
              <Button type="submit" loading={saving}>Save policies</Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}

/* ---------- DLQ Viewer ---------- */
export function AdminDlqPage() {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const [statusFilter, setStatusFilter] = useState<'open' | 'replayed' | 'discarded' | ''>('open');
  const [queueFilter, setQueueFilter] = useState('');
  const [inspectJob, setInspectJob] = useState<DlqJob | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const query = useInfiniteQuery({
    queryKey: ['admin', 'dlq', statusFilter, queueFilter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<PaginatedResponse<DlqJob>>('/admin/dlq', {
        status: statusFilter || undefined,
        queueName: queueFilter || undefined,
        limit: 50,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => (last.page.hasMore ? (last.page.nextCursor ?? undefined) : undefined),
  });

  const action = async (jobId: string, kind: 'replay' | 'discard') => {
    setBusyId(jobId);
    try {
      await api.post(`/admin/dlq/${jobId}/${kind}`);
      push({ tone: 'success', title: kind === 'replay' ? 'Job re-enqueued' : 'Job discarded' });
      await queryClient.invalidateQueries({ queryKey: ['admin', 'dlq'] });
    } catch (err) {
      push({
        tone: 'error',
        title: `Could not ${kind} job`,
        description: err instanceof Error ? err.message : 'Operation failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const jobs = query.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Failed jobs (DLQ)"
        description="Inspect dead-letter background jobs and replay or discard them safely."
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {(['open', 'replayed', 'discarded', ''] as const).map((s) => (
            <button
              key={s || 'all'}
              type="button"
              aria-pressed={statusFilter === s}
              onClick={() => setStatusFilter(s)}
              className={cn(
                'min-h-[36px] rounded-full border px-3.5 text-xs font-bold capitalize',
                statusFilter === s
                  ? 'border-[#0F172A] bg-[#0F172A] text-white'
                  : 'border-slate-300 bg-white text-slate-700',
              )}
            >
              {s || 'All'}
            </button>
          ))}
        </div>
        <Select
          aria-label="Filter DLQ by queue"
          value={queueFilter}
          onChange={(e) => setQueueFilter(e.target.value)}
          className="w-48"
        >
          <option value="">All queues</option>
          <option value="report-ai">report-ai</option>
          <option value="deduplication">deduplication</option>
          <option value="notifications">notifications</option>
          <option value="sla">sla</option>
          <option value="analytics">analytics</option>
          <option value="cleanup">cleanup</option>
          <option value="outbox-relay">outbox-relay</option>
        </Select>
      </div>

      {query.isError && <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />}

      {query.isLoading ? (
        <Skeleton className="h-56 w-full" />
      ) : jobs.length === 0 ? (
        <EmptyState title="No dead-letter jobs" description="All background queues are running smoothly." />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">Queue / Job</th>
                  <th className="px-4 py-3">Error</th>
                  <th className="px-4 py-3">Attempts</th>
                  <th className="px-4 py-3">Failed</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="px-4 py-3">
                      <p className="font-bold text-[#0F172A]">{j.queueName}</p>
                      <p className="tabular-nums text-xs text-slate-500">{j.jobName} · {j.jobId}</p>
                    </td>
                    <td className="max-w-sm truncate px-4 py-3 text-xs text-rose-800">{j.errorMessage}</td>
                    <td className="tabular-nums px-4 py-3 text-xs font-bold text-slate-700">{j.attemptsMade}</td>
                    <td className="tabular-nums px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                      {formatDateTime(j.failedAt)}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex gap-1.5">
                        <Button size="sm" variant="ghost" onClick={() => setInspectJob(j)}>
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          Inspect
                        </Button>
                        {j.status === 'open' && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              loading={busyId === j.id}
                              onClick={() => void action(j.id, 'replay')}
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              Replay
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-[#DC2626]"
                              disabled={busyId === j.id}
                              onClick={() => void action(j.id, 'discard')}
                            >
                              Discard
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {query.hasNextPage && (
            <div className="border-t border-slate-200 bg-slate-50 p-3 text-center">
              <Button
                size="sm"
                variant="outline"
                loading={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                Load more jobs
              </Button>
            </div>
          )}
        </Card>
      )}

      <Modal
        open={Boolean(inspectJob)}
        onClose={() => setInspectJob(null)}
        title={`Job payload · ${inspectJob?.queueName ?? ''}`}
        description={inspectJob?.errorMessage}
        size="lg"
      >
        <pre className="max-h-96 overflow-auto rounded-lg bg-[#0F172A] p-4 text-xs text-slate-100">
          {JSON.stringify(inspectJob?.payload ?? inspectJob?.payloadJson ?? {}, null, 2)}
        </pre>
      </Modal>
    </div>
  );
}

/* ---------- Platform Orgs ---------- */
export function PlatformOrgsPage() {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [editingOrg, setEditingOrg] = useState<OrganisationSummary | null>(null);
  const [editName, setEditName] = useState('');
  const [editTz, setEditTz] = useState('UTC');
  const [editStatus, setEditStatus] = useState<'active' | 'suspended'>('active');
  const [saving, setSaving] = useState(false);

  const query = useQuery({
    queryKey: ['platform', 'organisations'],
    queryFn: () => api.get<PaginatedResponse<OrganisationSummary>>('/platform/organisations', { limit: 100 }),
  });

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const created = await api.post<
        OrganisationSummary & { bootstrapAdmin?: { invitePath?: string; mode?: string } }
      >('/platform/organisations', {
        name: name.trim(),
        slug: slug.trim().toLowerCase(),
        timezone: timezone.trim() || 'UTC',
        ...(adminEmail.trim() && adminName.trim()
          ? {
              bootstrapAdmin: {
                email: adminEmail.trim(),
                fullName: adminName.trim(),
                ...(adminPassword.trim() ? { password: adminPassword.trim() } : {}),
              },
            }
          : {}),
      });
      if (created.bootstrapAdmin?.invitePath) {
        setInviteLink(`${window.location.origin}${created.bootstrapAdmin.invitePath}`);
      } else {
        setInviteLink(null);
      }
      push({ tone: 'success', title: 'Organisation provisioned' });
      setOpen(false);
      setName('');
      setSlug('');
      setTimezone('UTC');
      setAdminEmail('');
      setAdminName('');
      setAdminPassword('');
      await queryClient.invalidateQueries({ queryKey: ['platform', 'organisations'] });
    } catch (err) {
      push({ tone: 'error', title: 'Create failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditOrg = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingOrg) return;
    setSaving(true);
    try {
      await api.patch(`/platform/organisations/${editingOrg.id}`, {
        name: editName.trim(),
        timezone: editTz.trim() || 'UTC',
        status: editStatus,
      });
      push({ tone: 'success', title: 'Organisation updated' });
      setEditingOrg(null);
      await queryClient.invalidateQueries({ queryKey: ['platform', 'organisations'] });
    } catch (err) {
      push({ tone: 'error', title: 'Update failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async (org: OrganisationSummary) => {
    const next = org.status === 'active' ? 'suspended' : 'active';
    try {
      await api.patch(`/platform/organisations/${org.id}`, { status: next });
      push({ tone: 'success', title: `${org.name} set to ${next}` });
      await queryClient.invalidateQueries({ queryKey: ['platform', 'organisations'] });
    } catch {
      push({ tone: 'error', title: 'Status update failed' });
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform organisations"
        description="Provision, configure, activate, or suspend CivicOps tenant workspaces."
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New organisation
          </Button>
        }
      />

      {inviteLink && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-950">
          <div className="min-w-0">
            <span className="font-bold">Initial Org Admin invite link: </span>
            <code className="break-all font-mono">{inviteLink}</code>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void navigator.clipboard?.writeText(inviteLink);
              push({ tone: 'success', title: 'Invite link copied' });
            }}
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            Copy link
          </Button>
        </div>
      )}

      {query.isError && <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />}

      {query.isLoading ? (
        <Skeleton className="h-56 w-full" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">Organisation</th>
                  <th className="px-4 py-3">Slug</th>
                  <th className="px-4 py-3">Timezone</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {(query.data?.data ?? []).map((o) => (
                  <tr key={o.id}>
                    <td className="px-4 py-3 font-bold text-[#0F172A]">{o.name}</td>
                    <td className="tabular-nums px-4 py-3 text-xs text-slate-600">{o.slug}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{o.timezone}</td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          'rounded-full border px-2.5 py-0.5 text-xs font-bold',
                          o.status === 'active'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-rose-200 bg-rose-50 text-rose-800',
                        )}
                      >
                        {o.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditingOrg(o);
                            setEditName(o.name);
                            setEditTz(o.timezone);
                            setEditStatus(o.status === 'suspended' ? 'suspended' : 'active');
                          }}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Edit
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => void toggleStatus(o)}>
                          {o.status === 'active' ? 'Suspend' : 'Activate'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="Provision organisation">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="po-name" label="Name" required>
              <Input id="po-name" required value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field id="po-slug" label="Slug" required>
              <Input id="po-slug" required pattern="[a-z0-9-]+" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} />
            </Field>
          </div>
          <Field id="po-tz" label="Timezone" required>
            <Input id="po-tz" required value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="UTC" />
          </Field>
          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-600">
              Bootstrap Initial Org Admin (optional)
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="po-adm-name" label="Admin full name">
                <Input id="po-adm-name" value={adminName} onChange={(e) => setAdminName(e.target.value)} placeholder="Jordan Patel" />
              </Field>
              <Field id="po-adm-email" label="Admin email">
                <Input id="po-adm-email" type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} placeholder="admin@city.example" />
              </Field>
            </div>
            <Field id="po-adm-pw" label="Initial password (optional)" hint="Leave blank to generate an invitation link instead.">
              <Input id="po-adm-pw" type="password" minLength={10} value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Provision</Button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(editingOrg)} onClose={() => setEditingOrg(null)} title={`Edit ${editingOrg?.name ?? ''}`}>
        <form onSubmit={handleSaveEditOrg} className="space-y-4">
          <Field id="pe-name" label="Name" required>
            <Input id="pe-name" required value={editName} onChange={(e) => setEditName(e.target.value)} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="pe-tz" label="Timezone" required>
              <Input id="pe-tz" required value={editTz} onChange={(e) => setEditTz(e.target.value)} />
            </Field>
            <Field id="pe-status" label="Status" required>
              <Select id="pe-status" value={editStatus} onChange={(e) => setEditStatus(e.target.value as 'active' | 'suspended')}>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </Select>
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditingOrg(null)}>Cancel</Button>
            <Button type="submit" loading={saving}>Save changes</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
