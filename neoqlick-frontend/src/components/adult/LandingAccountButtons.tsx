import { Button } from '@/components/ui/Button';

/**
 * A signed-out visitor's two ways in on an app landing: "Create account" first and primary (most
 * of them have none yet), "Sign in" second.
 */
export function LandingAccountButtons({
  registerLabel,
  signInLabel,
  signInHref,
}: {
  registerLabel: string;
  signInLabel: string;
  signInHref: string;
}) {
  return (
    <>
      <Button href="/register">{registerLabel}</Button>
      <Button href={signInHref} variant="outline">
        {signInLabel}
      </Button>
    </>
  );
}
