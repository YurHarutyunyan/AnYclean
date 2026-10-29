// The account moved to the Profile tab; this keeps old links and pushes to /account working.
import { Redirect } from 'expo-router';

export default function Account() {
  return <Redirect href="/profile" />;
}
