import type { Page } from '@playwright/test';
import { expect, openProjectsDrawer, test } from './fixtures';

// PLAN-052: projects are reached from a palette and a drawer, not listed in the sidebar.

const navigate = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name }).click();

test('the terminal sidebar lists only open terminals; the palette opens a project action', async ({
  atlas,
}) => {
  atlas.cli('project', 'add', atlas.workspace('alpha'));
  atlas.cli('project', 'add', atlas.workspace('beta'));
  const { app, page } = await atlas.launch();
  await navigate(page, 'Terminals');

  const sidebar = page.getByRole('navigation', { name: 'Terminal groups' });
  await expect(sidebar).toBeVisible();
  await expect(sidebar).not.toContainText('alpha');
  await expect(sidebar).not.toContainText('beta');

  // Button: search, choose the project, then its action, with the keyboard only.
  await sidebar.getByRole('button', { name: 'Search projects' }).click();
  const palette = page.getByTestId('project-palette');
  const search = palette.getByRole('combobox');
  await expect(search).toBeFocused();
  await expect(palette.getByTestId('palette-project')).toHaveCount(2);
  await search.fill('ALP');
  await expect(palette.getByTestId('palette-project')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(palette.getByRole('combobox', { name: 'Search actions for alpha…' })).toBeFocused();
  await expect(palette.getByTestId('project-action-open-terminal')).toBeVisible();

  // Escape and Backspace in an empty search go back to the projects, keeping the palette.
  await page.keyboard.press('Escape');
  await expect(palette.getByRole('combobox', { name: 'Search projects…' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await expect(palette.getByRole('combobox', { name: 'Search projects…' })).toBeVisible();
  await page.keyboard.press('Enter');

  await page.keyboard.type('open term');
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
  await expect(sidebar.getByTestId('sidebar-terminal')).toHaveCount(1);
  await expect(sidebar).not.toContainText('beta');

  // Shortcut: the project just used comes first, under "Recently opened".
  await atlas.menu(app, 'projects.palette');
  await expect(palette).toBeVisible();
  const recent = palette.getByRole('group', { name: 'Recently opened' });
  await expect(recent.getByTestId('palette-project')).toHaveText('alpha');
  await expect(
    palette.getByRole('group', { name: 'Projects' }).getByTestId('palette-project'),
  ).toHaveText('beta');
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  // The terminal that had the keyboard gets it back.
  await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused();
});

test('the drawer and the palette open from their shortcuts in any view and close with Escape', async ({
  atlas,
}) => {
  atlas.cli('project', 'add', atlas.workspace('gamma'));
  const { app, page } = await atlas.launch();

  // From the Projects view: the shortcut switches to Terminals and shows the drawer.
  await atlas.menu(app, 'projects.drawer');
  const drawer = page.getByTestId('projects-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('drawer-project')).toHaveCount(1);
  await drawer.getByRole('searchbox', { name: 'Filter projects' }).fill('nothing');
  await expect(drawer.getByRole('status')).toContainText('No project matches');
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  // The button opens it as well, without the previous filter; details close it and show
  // the project sheet.
  await openProjectsDrawer(page);
  await expect(drawer.getByRole('searchbox', { name: 'Filter projects' })).toHaveValue('');
  await drawer.getByRole('button', { name: 'gamma', exact: true }).click();
  await drawer.getByRole('button', { name: 'Project details' }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByTestId('project-sheet')).toContainText('gamma');
  await page.keyboard.press('Escape');

  await navigate(page, 'Sessions');
  await atlas.menu(app, 'projects.palette');
  await expect(page.getByTestId('project-palette')).toBeVisible();
  await page.getByTestId('project-palette').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('project-palette')).toBeHidden();
});

test('every project choice uses the searchable project picker (PLAN-085)', async ({ atlas }) => {
  atlas.cli('project', 'add', atlas.workspace('alpha'));
  atlas.cli('project', 'add', atlas.workspace('beta'));
  const { page } = await atlas.launch();
  await navigate(page, 'Terminals');
  const sidebar = page.getByRole('navigation', { name: 'Terminal groups' });

  // Escape closes the picker and gives the keyboard back to the menu button.
  const moreWays = page.getByRole('button', { name: 'More ways to open a terminal' });
  await moreWays.click();
  await page.getByRole('menuitem', { name: 'Open in project…' }).click();
  const picker = page.getByTestId('terminal-project-picker');
  await expect(picker.getByRole('combobox', { name: 'Search projects…' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(moreWays).toBeFocused();

  // Without actions, choosing a project closes the picker and opens the terminal in it.
  await moreWays.click();
  await page.getByRole('menuitem', { name: 'Open in project…' }).click();
  await expect(picker.getByRole('combobox', { name: 'Search projects…' })).toBeFocused();
  await expect(picker.getByRole('option')).toHaveText(['alpha', 'beta']);
  await page.keyboard.type('bet');
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden();
  await expect(sidebar.getByTestId('sidebar-terminal')).toHaveCount(1);
  await expect(sidebar.getByTestId('sidebar-terminal')).toContainText('beta');

  // A terminal is associated through the same picker, which offers "No project" first.
  const terminal = sidebar.getByTestId('sidebar-terminal').first();
  await terminal.getByRole('button', { name: /^Actions for / }).click();
  await page.getByTestId('terminal-actions').getByRole('menuitem', { name: 'Project…' }).click();
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('option').first()).toHaveText('No project (standalone)');
  await expect(picker.getByRole('option', { name: 'beta' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await picker.getByRole('option', { name: 'alpha' }).click();
  await expect(picker).toBeHidden();
  await expect(terminal).toContainText('alpha');

  // Form fields and filters open it too, with their own choices pinned first.
  await navigate(page, 'Operations');
  const filter = page.getByRole('combobox', { name: 'Project filter' });
  await expect(filter).toHaveText('All projects');
  await filter.click();
  const filterPicker = page.getByTestId('project-picker');
  await expect(filterPicker.getByRole('option').first()).toHaveText('All projects');
  await page.keyboard.type('alp');
  await page.keyboard.press('Enter');
  await expect(filterPicker).toBeHidden();
  await expect(filter).toHaveText('alpha');
  await expect(filter).toBeFocused();
});
