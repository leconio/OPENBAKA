import { t as tr } from '../../i18n/src/index.mjs';
import { readPhoneFocus } from './phone-observation.mjs';
import { phonePageChanged } from './phone-touch.mjs';

function textEditor(output, packageName, submit) {
  if (!/^[\t ]*(?:isShowing: |mInputShown=)true\r?$/m.test(output)) return null;
  const info = output.match(/^[\t ]*(?:curEditorInfo|mCurAttribute|mCurEditorInfo):[^\r\n]*\r?\n/m);
  if (!info) return null;
  const fields = output
    .slice(info.index + info[0].length)
    .split('\n', 6)
    .join('\n');
  if (fields.match(/\bpackageName=([\w.]+)/)?.[1] !== packageName) return null;
  const type = Number(fields.match(/\binputType=(0x[\da-f]+)/i)?.[1]);
  const action = Number(fields.match(/\bimeOptions=(0x[\da-f]+)/i)?.[1]) & 255;
  if ((type & 15) !== 1 || [0x80, 0x90, 0xe0].includes(type & 0xff0)) return null;
  if (submit && ![2, 3, 6].includes(action)) return null;
  return [packageName, type, action, fields.match(/\bfieldId=(0x[\da-f]+)/i)?.[1]].join(':');
}

const normalizeText = (value) => value.normalize('NFKC').trim().replace(/\s+/g, ' ');

export async function replaceImageText(device, mobile, reader, args, options, expectedFocus) {
  const { device: serial, text, replace: region, submit } = args;
  const { signal, phoneAction } = options;
  const connection = device.connection(serial);
  const command = { serial, connection, signal, timeout: 5000 };
  let mayHaveEdited = false;
  let verified = false;
  const reply = (key, outcome, isError) => ({
    isError,
    content: [{ type: 'text', text: tr(key) }],
    structuredContent: { action: { outcome }, textReplacement: { verified } },
  });
  try {
    const frame = await reader.frame(serial, signal, 'adb', expectedFocus);
    if (
      !connection ||
      !frame.focus ||
      !frame.window ||
      region.x + region.width > frame.inputWidth ||
      region.y + region.height > frame.inputHeight ||
      (region.y * frame.height) / frame.inputHeight < frame.statusRows
    )
      throw phonePageChanged();
    const editor = async () => {
      phoneAction.check();
      const [focus, dump] = await Promise.all([
        readPhoneFocus(device, serial, signal),
        device.adb(['shell', 'dumpsys', '-t', '3', 'input_method'], command),
      ]);
      phoneAction.check();
      if (focus?.key !== frame.focus || device.connection(serial) !== connection) throw phonePageChanged();
      return textEditor(dump, frame.packageName, submit);
    };
    const initial = await editor();
    if (!initial) throw phonePageChanged();
    const checkEditor = async () => {
      if ((await editor()) !== initial) throw phonePageChanged();
    };
    const result = await mobile.call(
      'mobile_type_keys',
      { device: serial, text },
      {
        ...options,
        phoneAction: {
          ...phoneAction,
          beforeDispatch: async () => {
            await checkEditor();
            await device.shell(['input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_A'], command);
            await checkEditor();
            mayHaveEdited = true;
          },
        },
      },
    );
    if (result.isError || result.structuredContent?.action?.outcome !== 'confirmed')
      return reply('host.phoneTextNotVerified', 'unknown', true);
    const wanted = normalizeText(text);
    const readValue = async () =>
      normalizeText(
        await reader.textInRegion(await reader.frame(serial, signal, 'adb', frame.focus), region, signal),
      );
    let observed = await readValue();
    // An OCR bar is only a caret if it disappears or moves with the cursor.
    const verifyCaret = observed === wanted + '|';
    if (verifyCaret) {
      await checkEditor();
      await device.shell(['input', 'keyevent', 'KEYCODE_MOVE_HOME'], command);
      observed = await readValue();
    }
    verified = observed === wanted || (verifyCaret && observed === '|' + wanted);
    if (!verified) return reply('host.phoneTextNotVerified', 'unknown', true);
    if (submit) {
      await checkEditor();
      phoneAction.check();
      await device.shell(['input', 'keyevent', 'KEYCODE_ENTER'], command);
    } else if (verifyCaret) {
      await checkEditor();
      await device.shell(['input', 'keyevent', 'KEYCODE_MOVE_END'], command);
    }
    return reply(submit ? 'host.phoneVerifiedSearchSubmitted' : 'host.phoneTextVerified', 'confirmed', false);
  } catch (error) {
    signal.throwIfAborted();
    if (mayHaveEdited) return reply('host.phoneActionOutcomeUnknown', 'unknown', true);
    if (error.code !== 'PHONE_PAGE_CHANGED') throw error;
    return reply('host.phoneTextFieldUnavailable', 'not_sent', true);
  }
}
