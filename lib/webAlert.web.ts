import { Alert } from 'react-native';

// react-native-web's Alert.alert does nothing, so on the website the
// "Face registered" message and the sign-out confirmation would never show.
// Use the browser's own dialogs instead.
Alert.alert = (title, message, buttons) => {
  const text = [title, message].filter(Boolean).join('\n\n');
  if (!buttons || buttons.length <= 1) {
    window.alert(text);
    buttons?.[0]?.onPress?.();
    return;
  }
  const cancel = buttons.find((b) => b.style === 'cancel');
  const action = [...buttons].reverse().find((b) => b.style !== 'cancel');
  if (window.confirm(text)) action?.onPress?.();
  else cancel?.onPress?.();
};
