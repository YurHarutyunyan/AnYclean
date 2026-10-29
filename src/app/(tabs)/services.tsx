// Services tab: a card per service, with what it includes, the add-ons and the price.
import { ScrollView, StyleSheet } from 'react-native';

import { ServiceCard } from '@/components/ServiceCard';
import { SERVICES } from '@/lib/services';
import { spacing } from '@/theme';

export default function Services() {
  return (
    <ScrollView contentContainerStyle={styles.content}>
      {SERVICES.map((service) => (
        <ServiceCard key={service.id} service={service} variant="full" />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg },
});
