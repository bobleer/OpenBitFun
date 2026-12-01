import { useCallback, useLayoutEffect, useRef } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useI18n } from './i18n';
import type { CrewBoardModel } from './boardModel';

export function useConfirmBoardReplacement(model: CrewBoardModel, api: ExcalidrawImperativeAPI | null, refresh?: () => Promise<void>) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>();
  useLayoutEffect(() => () => dialog.current?.close(), [model]);
  return useCallback(async () => {
    try {
      await refresh?.();
      if (!model.getNotes().length && !model.getDrawingCount() && model.getBackgroundColor() === 'transparent'
          && !api?.getSceneElements().length) return true;
      const revision = model.getRevision();
      dialog.current?.close();
      const box = document.createElement('dialog');
      dialog.current = box;
      const form = document.createElement('form');
      form.method = 'dialog';
      const title = document.createElement('h3'), message = document.createElement('p');
      title.textContent = t('boardCanvas.replaceTitle');
      message.textContent = t('boardCanvas.replaceMessage');
      form.append(title, message);
      for (const [value, label] of [['cancel', 'personal.cancel'], ['replace', 'boardCanvas.replaceConfirm']]) {
        const button = document.createElement('button');
        button.value = value; button.textContent = t(label); form.append(button);
      }
      box.append(form); document.body.append(box);
      const choice = new Promise<boolean>(resolve => box.onclose = () => { box.remove(); resolve(box.returnValue === 'replace'); });
      box.showModal();
      if (!await choice) return false;
      await refresh?.();
      if (model.getRevision() === revision) return true;
      api?.setToast({ message: t('boardCanvas.replaceChanged') });
    } catch { api?.setToast({ message: t('personal.storageError') }); }
    return false;
  }, [model, api, refresh, t]);
}
