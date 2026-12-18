/**
 * 5071 Design System — single import surface.
 *
 * Everything in the app imports design-system components from `@/ds`, never
 * from `@/ds/components/...`. The lint rule copied from the design system's
 * own `_adherence.oxlintrc.json` enforces this, so component internals stay
 * free to move without touching call sites.
 *
 * Design tokens are CSS custom properties, loaded once via `styles.css` in
 * `src/app/layout.tsx`. Use them (`var(--accent)`, `var(--space-4)`, ...) —
 * never hard-coded hex colours or pixel scales.
 */

export { Icon } from './components/brand/Icon.jsx';
export { glyphs, type GlyphName } from './icons/glyphs';
export { Logo } from './components/brand/Logo.jsx';

export { Badge } from './components/core/Badge.jsx';
export { Button, ButtonLink } from './components/core/Button.jsx';
export { IconButton } from './components/core/IconButton.jsx';
export { Tag } from './components/core/Tag.jsx';

export { Avatar } from './components/data/Avatar.jsx';
export { Card } from './components/data/Card.jsx';
export { ListItem } from './components/data/ListItem.jsx';
export { ProgressRing } from './components/data/ProgressRing.jsx';
export { SortableChapterRow } from './components/data/SortableChapterRow.jsx';
export { StatTile } from './components/data/StatTile.jsx';

export { Callout } from './components/feedback/Callout.jsx';
export { Dialog, DialogClose } from './components/feedback/Dialog.jsx';
export { Drawer } from './components/feedback/Drawer.jsx';
export { Popover } from './components/feedback/Popover.jsx';
export { HelpPopover } from './components/feedback/HelpPopover';
export { SlantWaveLoader } from './components/feedback/SlantWaveLoader';
export { Toast } from './components/feedback/Toast.jsx';
export { Tooltip } from './components/feedback/Tooltip.jsx';

export { Checkbox } from './components/forms/Checkbox.jsx';
export { ChoiceCard } from './components/forms/ChoiceCard.jsx';
export { CourtRow } from './components/forms/CourtRow.jsx';
export { CourtTile } from './components/forms/CourtTile.jsx';
export { DayOptionRow } from './components/forms/DayOptionRow.jsx';
export { Field } from './components/forms/Field.jsx';
export { Input } from './components/forms/Input.jsx';
export { Radio } from './components/forms/Radio.jsx';
export { Select } from './components/forms/Select.jsx';
export { Stepper } from './components/forms/Stepper.jsx';
export { Switch } from './components/forms/Switch.jsx';

export { Menu } from './components/navigation/Menu.jsx';
export { SegmentedControl } from './components/navigation/SegmentedControl.jsx';
export { Tabs } from './components/navigation/Tabs.jsx';

export { CrossCell } from './components/print/CrossCell.jsx';
export { MatchBox } from './components/print/MatchBox.jsx';
export { PlaceBox } from './components/print/PlaceBox.jsx';
export { PrintPage } from './components/print/PrintPage.jsx';
export { PrintTable } from './components/print/PrintTable.jsx';
