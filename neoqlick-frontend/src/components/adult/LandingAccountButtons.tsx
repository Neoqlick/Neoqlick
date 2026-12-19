import { Button } from '@/components/ui/Button';

/**
 * A signed-out visitor's two ways in on an app landing: "Create account" first and primary (most
 * of them have none yet), "Sign in" second.
 */
export function LandingAccountButtons({
  registerLabel,
  signInLabel,
  registerHref,
  signInHref,
}: {
  registerLabel: string;
  signInLabel: string;
  registerHref: string;
  signInHref: string;
}) {
  return (
    <>
      <Button href={registerHref}>{registerLabel}</Button>
      <Button href={signInHref} variant="secondary">
        {signInLabel}
      </Button>
    </>
  );
}
