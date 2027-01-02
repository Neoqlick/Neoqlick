import type { RefObject } from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import styles from './VideochatRoom.module.css';

/** What a row of the menu or a picker of devices needs to know. */
export type Devices = {
  items: MediaDeviceInfo[];
  selected: string;
  onSelect: (id: string) => void;
};

/** The words of the menu, given by the screen that shows it (each screen speaks for itself). */
export type CallMenuText = {
  title: string;
  close: string;
  report: string;
  block: string;
  switchCamera: string;
  cameraSelect: string;
  micSelect: string;
  /** A camera or microphone that has no name of its own, by its place in the list. */
  cameraOption: (number: number) => string;
  micOption: (number: number) => string;
};

type CallMenuViewProps = {
  dialog: RefObject<HTMLDialogElement | null>;
  /** The ids of the title and of the two pickers: one set per screen. */
  ids: { title: string; camera: string; mic: string };
  text: CallMenuText;
  canReport: boolean;
  onReport: () => void;
  onBlock: () => void;
  onSwitchCamera: (() => void) | null;
  busy: boolean;
  cameras: Devices;
  microphones: Devices;
};

/**
 * "More" of a call screen: report and block, and which camera and microphone. The markup and the
 * look are one for Videochat and for the calls of a conversation; the words come from the screen.
 */
export function CallMenuView({
  dialog,
  ids,
  text,
  canReport,
  onReport,
  onBlock,
  onSwitchCamera,
  busy,
  cameras,
  microphones,
}: CallMenuViewProps) {
  const close = () => dialog.current?.close();
  /** One press, and the menu is out of the way of what comes next. */
  const choose = (action: () => void) => () => {
    close();
    action();
  };
  const picker = (
    field: string,
    label: string,
    devices: Devices,
    unnamed: (number: number) => string,
  ) =>
    devices.items.length > 1 ? (
      <div className={styles.deviceField}>
        <label htmlFor={field}>{label}</label>
        <select
          id={field}
          className={styles.select}
          value={devices.selected}
          onChange={(event) => devices.onSelect(event.target.value)}
          disabled={busy}
        >
          {devices.items.map((device, index) => (
            <option key={device.deviceId || index} value={device.deviceId}>
              {device.label || unnamed(index + 1)}
            </option>
          ))}
        </select>
      </div>
    ) : null;

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- a press outside closes it; Escape and the button do the same
    <dialog
      ref={dialog}
      className={styles.menu}
      aria-labelledby={ids.title}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className={styles.menuBody}>
        <div className={styles.menuHead}>
          <h2 id={ids.title} className={styles.menuTitle}>
            {text.title}
          </h2>
          <Button
            variant="ghost"
            iconOnly
            onClick={close}
            aria-label={text.close}
            title={text.close}
          >
            <Icon name="close" size="lg" />
          </Button>
        </div>
        <Button
          variant="ghost"
          menuRow
          className={styles.menuRow}
          onClick={choose(onReport)}
          disabled={!canReport}
        >
          <Icon name="flag" /> {text.report}
        </Button>
        <Button
          variant="ghost"
          menuRow
          className={styles.menuRow}
          onClick={choose(onBlock)}
          disabled={!canReport}
        >
          <Icon name="block" /> {text.block}
        </Button>
        {onSwitchCamera ? (
          <Button
            variant="ghost"
            menuRow
            className={styles.menuRow}
            onClick={choose(onSwitchCamera)}
            disabled={busy}
          >
            <Icon name="flip" /> {text.switchCamera}
          </Button>
        ) : null}
        {picker(ids.camera, text.cameraSelect, cameras, text.cameraOption)}
        {picker(ids.mic, text.micSelect, microphones, text.micOption)}
      </div>
    </dialog>
  );
}
