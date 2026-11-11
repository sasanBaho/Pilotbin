'use client';

import { useEffect } from 'react';

import { readPlanChoiceFromQuery, savePlanChoice } from '../plan-choice';

/**
 * On /signup/ and /login/: keeps the plan chosen on the pricing page for the billing page
 * (D-178 §15). Reads the address once; renders nothing.
 */
export function CapturePlanChoice() {
  useEffect(() => {
    const choice = readPlanChoiceFromQuery(new URLSearchParams(window.location.search));
    if (choice !== null) savePlanChoice(choice);
  }, []);
  return null;
}
