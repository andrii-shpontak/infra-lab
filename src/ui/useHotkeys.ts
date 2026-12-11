import { useEffect } from 'react';
import { deriveEdges } from '../engine';
import { labStore } from '../store';

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function useHotkeys(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // Inside a field the browser's own text undo and Backspace must keep working.
      if (isEditable(event.target)) return;
      const state = labStore.getState();
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (mod && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) state.redo();
        else state.undo();
      } else if (mod && key === 'y') {
        event.preventDefault();
        state.redo();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        const { selection, project } = state;
        if (!selection || !project) return;
        if (selection.type === 'edge') {
          const edge = deriveEdges(project.graph).find((e) => e.id === selection.id);
          if (edge) state.disconnect(edge);
        } else if (selection.type === 'service') {
          state.removeNode(selection.id);
        } else if (selection.type === 'host') {
          state.removeHost(selection.id);
        } else if (selection.type === 'network') {
          state.removeNetwork(selection.id);
        } else {
          state.removeDnsZone(selection.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
