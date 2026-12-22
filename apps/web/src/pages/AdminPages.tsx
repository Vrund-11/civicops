import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  Eye,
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
import { useCurrentOrg, useDepartments, useZones } from '../lib/queries';
import type {
  Department,
  DlqJob,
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
  const queryClient = useQueryClient();
  const { push } = useToast();
  const query = useDepartments();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [categories, setCategories] = useState<ReportCategory[]>(['streetlight']);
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

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/departments', {
        name: name.trim(),
        code: code.trim().toUpperCase(),
        categoryRules: { categories, keywords: [] },
        slaRules: {
          low_hours: lowH,
          medium_hours: medH,
          high_hours: highH,
          critical_hours: critH,
        },
      });
      push({ tone: 'success', title: 'Department created' });
      setOpen(false);
      setName('');
      setCode('');
      await queryClient.invalidateQueries({ queryKey: ['departments'] });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Create failed',
        description: err instanceof Error ? err.message : 'Unable to create department.',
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
        description="Configure routing categories and priority SLA hour targets."
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add department
          </Button>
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
                  <th className="px-4 py-3">Categories</th>
                  <th className="px-4 py-3">SLA (L / M / H / C)</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {(query.data ?? []).map((d) => {
                  const sla = d.slaRules ?? d.slaRulesJson;
                  const cats = (d.categoryRules ?? d.categoryRulesJson)?.categories ?? [];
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
                      </td>
                      <td className="tabular-nums px-4 py-3 text-xs text-slate-700 whitespace-nowrap">
                        {sla
                          ? `${sla.low_hours}h / ${sla.medium_hours}h / ${sla.high_hours}h / ${sla.critical_hours}h`
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-[#DC2626] hover:bg-rose-50"
                          onClick={() => void handleDelete(d)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Delete
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="Create department">
        <form onSubmit={handleCreate} className="space-y-4">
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
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field id="sla-l" label="Low (h)"><Input id="sla-l" type="number" min={1} max={720} value={lowH} onChange={(e) => setLowH(Number(e.target.value))} /></Field>
            <Field id="sla-m" label="Med (h)"><Input id="sla-m" type="number" min={1} max={720} value={medH} onChange={(e) => setMedH(Number(e.target.value))} /></Field>
            <Field id="sla-h" label="High (h)"><Input id="sla-h" type="number" min={1} max={720} value={highH} onChange={(e) => setHighH(Number(e.target.value))} /></Field>
            <Field id="sla-c" label="Crit (h)"><Input id="sla-c" type="number" min={1} max={720} value={critH} onChange={(e) => setCritH(Number(e.target.value))} /></Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Create</Button>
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
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [minLat, setMinLat] = useState('12.95');
  const [maxLat, setMaxLat] = useState('12.99');
  const [minLng, setMinLng] = useState('77.57');
  const [maxLng, setMaxLng] = useState('77.61');
  const [saving, setSaving] = useState(false);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const sLat = Number(minLat);
    const nLat = Number(maxLat);
    const wLng = Number(minLng);
    const eLng = Number(maxLng);
    setSaving(true);
    try {
      await api.post('/zones', {
        name: name.trim(),
        code: code.trim().toUpperCase(),
        minLat: sLat,
        maxLat: nLat,
        minLng: wLng,
        maxLng: eLng,
        centroidLat: (sLat + nLat) / 2,
        centroidLng: (wLng + eLng) / 2,
        boundaryGeometry: {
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
        },
      });
      push({ tone: 'success', title: 'Zone created' });
      setOpen(false);
      setName('');
      setCode('');
      await queryClient.invalidateQueries({ queryKey: ['zones'] });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Create failed',
        description: err instanceof Error ? err.message : 'Unable to create zone.',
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
          <Button onClick={() => setOpen(true)}>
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
                    <td className="px-4 py-3 text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-[#DC2626] hover:bg-rose-50"
                        onClick={() => void handleDelete(z)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Delete
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="Create zone">
        <form onSubmit={handleCreate} className="space-y-4">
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
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Create zone</Button>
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

  const usersQuery = useQuery({
    queryKey: ['admin', 'users'],
    queryFn: () => api.get<PaginatedResponse<OrgMember>>('/users', { limit: 100 }),
  });

  const [inviteOpen, setInviteOpen] = useState(false);
  const [invEmail, setInvEmail] = useState('');
  const [invRole, setInvRole] = useState<OrgRole>('officer');
  const [invDept, setInvDept] = useState('');
  const [invZone, setInvZone] = useState('');
  const [saving, setSaving] = useState(false);

  const [editing, setEditing] = useState<OrgMember | null>(null);
  const [editRole, setEditRole] = useState<OrgRole>('officer');
  const [editDept, setEditDept] = useState('');
  const [editZone, setEditZone] = useState('');
  const [editStatus, setEditStatus] = useState<'active' | 'inactive' | 'suspended'>('active');

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/users/invite', {
        email: invEmail.trim(),
        role: invRole,
        departmentId: invDept || undefined,
        zoneId: invZone || undefined,
      });
      push({ tone: 'success', title: 'Invitation sent', description: invEmail });
      setInviteOpen(false);
      setInvEmail('');
      await queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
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

  const members = usersQuery.data?.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Users & crews"
        description="Invite staff or citizens, assign roles, departments, and home zones."
        actions={
          <Button onClick={() => setInviteOpen(true)}>
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            Invite user
          </Button>
        }
      />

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
                  <th className="px-4 py-3">Department</th>
                  <th className="px-4 py-3">Zone</th>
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
                      {(deptsQuery.data ?? []).find((d) => d.id === m.departmentId)?.name ?? '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {(zonesQuery.data ?? []).find((z) => z.id === m.zoneId)?.name ?? '—'}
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
                    <td className="px-4 py-3 text-right">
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
  const [inspectJob, setInspectJob] = useState<DlqJob | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['admin', 'dlq', statusFilter],
    queryFn: () =>
      api.get<PaginatedResponse<DlqJob>>('/admin/dlq', {
        status: statusFilter || undefined,
        limit: 50,
      }),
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

  const jobs = query.data?.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Failed jobs (DLQ)"
        description="Inspect dead-letter background jobs and replay or discard them safely."
      />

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
  const [saving, setSaving] = useState(false);

  const query = useQuery({
    queryKey: ['platform', 'organisations'],
    queryFn: () => api.get<PaginatedResponse<OrganisationSummary>>('/platform/organisations', { limit: 100 }),
  });

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/platform/organisations', { name, slug, timezone: 'UTC' });
      push({ tone: 'success', title: 'Organisation provisioned' });
      setOpen(false);
      setName('');
      setSlug('');
      await queryClient.invalidateQueries({ queryKey: ['platform', 'organisations'] });
    } catch (err) {
      push({ tone: 'error', title: 'Create failed', description: err instanceof Error ? err.message : undefined });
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
        description="Provision, activate, or suspend CivicOps tenant workspaces."
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New organisation
          </Button>
        }
      />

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
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {(query.data?.data ?? []).map((o) => (
                  <tr key={o.id}>
                    <td className="px-4 py-3 font-bold text-[#0F172A]">{o.name}</td>
                    <td className="tabular-nums px-4 py-3 text-xs text-slate-600">{o.slug}</td>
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
                    <td className="px-4 py-3 text-right">
                      <Button size="sm" variant="outline" onClick={() => void toggleStatus(o)}>
                        {o.status === 'active' ? 'Suspend' : 'Activate'}
                      </Button>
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
          <Field id="po-name" label="Name" required>
            <Input id="po-name" required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field id="po-slug" label="Slug" required>
            <Input id="po-slug" required pattern="[a-z0-9-]+" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Provision</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
