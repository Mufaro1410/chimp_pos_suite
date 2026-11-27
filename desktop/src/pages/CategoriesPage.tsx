import { P, type Category } from '@chimppos/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { errorMessage } from '../lib/errors';
import { useCategories } from '../lib/hooks';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, CheckField, DataTable, EmptyState, ErrorBox, Modal, PageHeader, SelectField, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';

export function CategoriesPage() {
  const { can } = useAuth();
  const q = useCategories();
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const byId = useMemo(() => new Map((q.data ?? []).map((c) => [c.id, c])), [q.data]);
  const canManage = can(P.categoriesManage);

  return (
    <>
      <PageHeader title="Categories" subtitle="Group products so they are easier to find and report on."
        actions={canManage && <Button variant="primary" onClick={() => setEditing('new')}>New category</Button>} />
      <div className="card">
        {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <DataTable
            caption="Categories"
            loading={q.isPending}
            rows={q.data}
            rowKey={(c) => c.id}
            onRowClick={canManage ? (c) => setEditing(c) : undefined}
            empty={<EmptyState title="No categories yet">{canManage && 'Add one to start organising your products.'}</EmptyState>}
            columns={[
              { key: 'n', header: 'Name', render: (c) => <><strong>{c.name}</strong>{c.description && <div className="muted" style={{ fontSize: 12 }}>{c.description}</div>}</> },
              { key: 'p', header: 'Parent', render: (c) => (c.parent_id ? byId.get(c.parent_id)?.name ?? '—' : '—') },
              { key: 's', header: 'Status', render: (c) => (c.is_active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>) },
            ]}
          />
        )}
      </div>
      {editing && <CategoryDialog category={editing === 'new' ? null : editing} all={q.data ?? []} onClose={() => setEditing(null)} />}
    </>
  );
}

function CategoryDialog({ category, all, onClose }: { category: Category | null; all: Category[]; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(category?.name ?? '');
  const [description, setDescription] = useState(category?.description ?? '');
  const [parent, setParent] = useState(category?.parent_id ? String(category.parent_id) : '');
  const [active, setActive] = useState(category?.is_active ?? true);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim() || null, parent_id: parent ? Number(parent) : null };
      return category ? api.categories.update(category.id, { ...body, expected_version: category.version, is_active: active }) : api.categories.create(body);
    },
    onSuccess: () => { toast.success(category ? 'Category saved' : 'Category created'); void qc.invalidateQueries({ queryKey: ['categories'] }); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) return setNameError('Required');
    setNameError(null);
    save.mutate();
  }

  return (
    <Modal title={category ? `Edit ${category.name}` : 'New category'} onClose={onClose}>
      <form noValidate className="stack" onSubmit={submit} aria-label="Category">
        {error && <Alert>{error}</Alert>}
        <TextField label="Name" value={name} error={nameError} onChange={(e) => setName(e.target.value)} autoFocus />
        <TextAreaField label="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
        <SelectField label="Parent category" value={parent} onChange={(e) => setParent(e.target.value)} hint="Optional. Lets you nest, e.g. Soft drinks inside Drinks.">
          <option value="">None (top level)</option>
          {all.filter((c) => c.id !== category?.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </SelectField>
        {category && <CheckField label="Active" checked={active} onChange={(e) => setActive(e.target.checked)} />}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" loading={save.isPending}>{category ? 'Save' : 'Create'}</Button>
        </div>
      </form>
    </Modal>
  );
}
