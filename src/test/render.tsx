// Tiny helpers for rendering a screen in jest and driving it like a user: find a field or button by its
// accessibility label (the translation keys, since tests mock `t`), type into it, press it.
import { act, type ReactElement } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

const handler = (n: TestInstance) => (n.props.onClick ?? n.props.onPress) as ((e: object) => void) | undefined;

const mounted: Root[] = [];

// Unmount after every test, so timers (the resend countdown) don't tick on after the test is over.
afterEach(async () => {
  const roots = mounted.splice(0);
  await act(async () => roots.forEach((r) => r.unmount()));
});

export async function render(element: ReactElement) {
  const root = createRoot();
  mounted.push(root);
  await act(async () => {
    root.render(element);
  });
  const all = (match: (n: TestInstance) => boolean) => root.container.queryAll(match);
  const labelled = (label: string) => all((n) => n.props.accessibilityLabel === label);
  const text = () => {
    const out: string[] = [];
    const walk = (n: TestInstance | string) => {
      if (typeof n === 'string') out.push(n);
      else n.children.forEach(walk);
    };
    walk(root.container);
    return out.join(' ');
  };
  return {
    root,
    /** All text on screen, joined. */
    text,
    /** Whether something with this accessibility label is on screen. */
    has: (label: string) => labelled(label).length > 0,
    /** Types into the text field with this label. */
    type: async (label: string, value: string) => {
      const input = labelled(label).find((n) => typeof n.props.onChangeText === 'function');
      if (!input) throw new Error(`No text field labelled "${label}"`);
      await act(async () => {
        input.props.onChangeText(value);
      });
    },
    /** Presses the field's keyboard "go" key. */
    submitField: async (label: string) => {
      const input = labelled(label).find((n) => typeof n.props.onSubmitEditing === 'function');
      if (!input) throw new Error(`No field labelled "${label}" with a submit handler`);
      await act(async () => {
        input.props.onSubmitEditing();
      });
    },
    /** Flips the switch with this label. */
    toggle: async (label: string, value: boolean) => {
      const node = labelled(label).find((n) => typeof n.props.onChange === 'function');
      if (!node) throw new Error(`No switch labelled "${label}"`);
      await act(async () => {
        node.props.onChange({ nativeEvent: { value } });
      });
    },
    /** Taps the button (or link / checkbox) with this label; throws if it is disabled. */
    press: async (label: string) => {
      const node = labelled(label).find((n) => handler(n));
      if (!node) throw new Error(`No pressable labelled "${label}"`);
      if (node.props.accessibilityState?.disabled) throw new Error(`"${label}" is disabled`);
      await act(async () => {
        handler(node)!({});
      });
    },
    /** Taps the button with this label even while it is disabled (for buttons that still react then). */
    pressAnyway: async (label: string) => {
      const node = labelled(label).find((n) => handler(n));
      if (!node) throw new Error(`No pressable labelled "${label}"`);
      await act(async () => {
        handler(node)!({});
      });
    },
    isDisabled: (label: string) => !!labelled(label)[0]?.props.accessibilityState?.disabled,
    /** Taps a pressable that has no accessibility label of its own, found by the text it shows. */
    pressText: async (shown: string, index = 0) => {
      const node = all((n) => !!handler(n) && JSON.stringify(n.toJSON()).includes(shown))[index];
      if (!node) throw new Error(`No pressable showing "${shown}"`);
      await act(async () => {
        handler(node)!({});
      });
    },
  };
}

/** Lets pending promises (mocked API calls) settle. */
export const flush = () => act(async () => {});
