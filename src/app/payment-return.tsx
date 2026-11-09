// Where the card payment page sends the client back (see lib/payments.ts). It only hands over to the order screen:
// back to the one already open underneath, or a fresh one when the app or web page was reopened by the link.
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { makeStyles, useColors } from '@/theme';

export default function PaymentReturn() {
  const colors = useColors();
  const styles = useStyles();
  const { order } = useLocalSearchParams<{ order?: string }>();

  useEffect(() => {
    const id = Number(order);
    if (!Number.isInteger(id) || id <= 0) {
      router.replace('/');
      return;
    }
    // Goes back to the order screen if it's in the stack, otherwise replaces this screen with it.
    router.dismissTo({ pathname: '/order/[id]', params: { id: String(id) } });
  }, [order]);

  return (
    <View style={styles.center}>
      <ActivityIndicator color={colors.primary} size="large" />
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
}));
