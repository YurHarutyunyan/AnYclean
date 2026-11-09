// Home tab: the greeting, for a guest the sign-in card, and one big button that opens the order form. Active orders are on History,
// a cleaner's jobs on Profile, the services on Services.
import { router } from 'expo-router';
import { Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { ForestBackground } from '@/components/ForestBackground';
import { GuestCard } from '@/components/GuestCard';
import { IntroDialog } from '@/components/IntroDialog';
import { Icon } from '@/components/Icon';
import { LanguageToggle } from '@/components/LanguageToggle';
import { Text } from '@/components/Text';
import { useAuth } from '@/store/authStore';
import { continuous, font, makeStyles, radius, spacing, useColors } from '@/theme';

export default function Home() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);

  return (
    // The tab bar is below; this screen draws its own top bar, so the top safe area is handled here.
    <SafeAreaView style={styles.flex} edges={['top']}>
      <ForestBackground />
      <IntroDialog />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.topBar}>
          <Text style={styles.greeting} numberOfLines={1}>
            {user?.name ? t('home.helloName', { name: user.name }) : t('home.hello')}
          </Text>
          <LanguageToggle />
        </View>

        {user ? null : <GuestCard />}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('home.cta')}
          onPress={() => router.push('/order/new')}
          style={({ pressed }) => [styles.order, pressed && styles.pressed]}
        >
          <Icon name="clean" size={36} color={colors.onMint} />
          <Text style={styles.orderTitle}>{t('home.cta')}</Text>
          <Text style={styles.orderHint}>{t('home.subtitle')}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1, backgroundColor: colors.homeBg },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  greeting: { flex: 1, fontSize: font.lg, fontWeight: '600', color: colors.text },
  order: {
    backgroundColor: colors.mint,
    borderRadius: radius.xl,
    ...continuous,
    padding: spacing.xl,
    gap: spacing.sm,
    alignItems: 'flex-start',
  },
  pressed: { opacity: 0.85 },
  orderTitle: { fontSize: font.xl, fontWeight: '700', color: colors.onMint },
  orderHint: { fontSize: font.md, lineHeight: 21, color: colors.onMint, opacity: 0.85 },
}));
