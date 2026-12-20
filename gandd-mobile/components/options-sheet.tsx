// A bottom sheet of choices. Use it instead of Alert.alert whenever there are
// more than 3 buttons: Android's native dialog only shows 3 and silently drops
// the rest, which reads as a broken button to a Play reviewer.
import { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, fonts, radius } from "@/lib/theme";

export type SheetOption = { label: string; onPress: () => void; destructive?: boolean };
type SheetRequest = { title: string; message?: string; options: SheetOption[] };

let externalShow: ((req: SheetRequest) => void) | null = null;

export function showOptions(req: SheetRequest) {
  externalShow?.(req);
}

export function OptionsSheetHost() {
  const [req, setReq] = useState<SheetRequest | null>(null);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    externalShow = setReq;
    return () => {
      externalShow = null;
    };
  }, []);

  const close = () => setReq(null);
  const choose = (opt: SheetOption) => {
    setReq(null);
    // Let the sheet close before a follow-up dialog opens.
    setTimeout(opt.onPress, 250);
  };

  return (
    <Modal
      visible={req !== null}
      transparent
      animationType="fade"
      onRequestClose={close}
      statusBarTranslucent
    >
      <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="Close">
        <Pressable style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]} onPress={() => {}}>
          {req ? (
            <>
              <Text style={styles.title}>{req.title}</Text>
              {req.message ? <Text style={styles.message}>{req.message}</Text> : null}
              {req.options.map((opt) => (
                <Pressable
                  key={opt.label}
                  onPress={() => choose(opt)}
                  style={({ pressed }) => [styles.option, pressed && styles.optionPressed]}
                  accessibilityRole="button"
                >
                  <Text style={[styles.optionText, opt.destructive && { color: colors.danger }]}>
                    {opt.label}
                  </Text>
                </Pressable>
              ))}
              <Pressable
                onPress={close}
                style={({ pressed }) => [
                  styles.option,
                  styles.cancel,
                  pressed && styles.optionPressed,
                ]}
                accessibilityRole="button"
              >
                <Text style={[styles.optionText, { color: colors.muted }]}>Cancel</Text>
              </Pressable>
            </>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.popover,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderColor: colors.border,
    borderWidth: 1,
    paddingTop: 18,
    paddingHorizontal: 16,
  },
  title: {
    color: colors.text,
    fontFamily: fonts.display,
    fontSize: 17,
    marginBottom: 4,
    paddingHorizontal: 4,
  },
  message: {
    color: colors.muted,
    fontFamily: fonts.body,
    fontSize: 14,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  option: {
    minHeight: 52,
    justifyContent: "center",
    paddingHorizontal: 4,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  optionPressed: { backgroundColor: colors.surfaceElevated },
  optionText: { color: colors.text, fontFamily: fonts.body, fontSize: 16 },
  cancel: { marginTop: 6 },
});
