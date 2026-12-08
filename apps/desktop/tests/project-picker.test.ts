import { describe, expect, it } from 'vitest';
import {
  pickerSections,
  projectPickerItems,
  type PickerItem,
} from '../src/renderer/src/components/project-picker/picker-items';
import type { ProjectDetails } from '../src/renderer/src/types';

const project = (id: string, name: string, available = true) =>
  ({
    project: { id, name, workspacePath: `/work/${id}` },
    availability: { status: available ? 'available' : 'missing' },
  }) as unknown as ProjectDetails;

const item = (value: string, extra: Partial<PickerItem> = {}): PickerItem => ({
  value,
  label: value,
  projectId: value,
  ...extra,
});

const shape = (sections: ReturnType<typeof pickerSections>) =>
  sections.map((section) => [section.label, section.items.map((entry) => entry.value)]);

describe('pickerSections', () => {
  const items = [
    item('all', { label: 'All projects', pinned: true }),
    item('alpha'),
    item('beta'),
    item('gamma'),
    item('repo', { section: 'Repositories' }),
  ];

  it('lists pinned items, then recent projects, then each section without the recent ones', () => {
    expect(shape(pickerSections(items, '', ['gamma', 'missing', 'alpha']))).toEqual([
      ['', ['all']],
      ['Recently opened', ['gamma', 'alpha']],
      ['Projects', ['beta']],
      ['Repositories', ['repo']],
    ]);
    expect(pickerSections(items, '', ['gamma'])[1]?.recent).toBe(true);
  });

  it('drops empty sections, such as "Recently opened" before any project was opened', () => {
    expect(shape(pickerSections(items, '', []))).toEqual([
      ['', ['all']],
      ['Projects', ['alpha', 'beta', 'gamma']],
      ['Repositories', ['repo']],
    ]);
  });

  it('puts recent projects back in their section while searching', () => {
    expect(shape(pickerSections(items, 'a', ['gamma']))).toEqual([
      ['', ['all']],
      ['Projects', ['alpha', 'beta', 'gamma']],
    ]);
    expect(shape(pickerSections(items, 'GAM', ['gamma']))).toEqual([['Projects', ['gamma']]]);
  });

  it('never lists an item without a project as recent', () => {
    const withoutProject = [item('folder', { projectId: undefined, section: 'Folders' })];
    expect(shape(pickerSections(withoutProject, '', ['folder']))).toEqual([
      ['Folders', ['folder']],
    ]);
  });

  it('is empty when nothing matches', () => {
    expect(pickerSections(items, 'zzz', [])).toEqual([]);
  });
});

describe('projectPickerItems', () => {
  const projects = [project('a', 'Alpha'), project('b', 'Beta', false)];

  it('values projects by id and marks unavailable folders', () => {
    expect(projectPickerItems(projects)).toEqual([
      { value: 'a', label: 'Alpha', projectId: 'a' },
      { value: 'b', label: 'Beta', projectId: 'b', detail: 'Unavailable' },
    ]);
  });

  it('prefixes values and disables unavailable projects when asked', () => {
    expect(
      projectPickerItems(projects, { valuePrefix: 'project:', disableUnavailable: true }),
    ).toEqual([
      { value: 'project:a', label: 'Alpha', projectId: 'a' },
      { value: 'project:b', label: 'Beta', projectId: 'b', detail: 'Unavailable', disabled: true },
    ]);
  });
});
