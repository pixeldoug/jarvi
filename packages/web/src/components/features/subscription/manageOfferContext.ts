import { createContext, useContext } from 'react';

/** Opens the plan screen over the page, where the trial can be canceled. Null without a single-plan offer. */
export const ManageOfferContext = createContext<(() => void) | null>(null);

export const useManageOffer = () => useContext(ManageOfferContext);
