/** Keep every branch outside a non-portal dialog out of keyboard and AT navigation. */
export function isolateDialog(dialog: HTMLElement) {
  const prior = new Map<HTMLElement, boolean>();
  let branch: HTMLElement = dialog;
  while (branch.parentElement) {
    for (const sibling of branch.parentElement.children) {
      if (sibling !== branch && sibling instanceof HTMLElement) {
        prior.set(sibling, sibling.inert);
        sibling.inert = true;
      }
    }
    if (branch.parentElement === document.body) break;
    branch = branch.parentElement;
  }
  return () => { prior.forEach((inert, element) => { element.inert = inert; }); };
}
