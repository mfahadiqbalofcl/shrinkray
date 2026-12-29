/** "14% smaller" or "25% larger", from a percent saved that is negative when a file grew. */
export const sizeChange = (percentSaved) => (percentSaved < 0 ? `${-percentSaved}% larger` : `${percentSaved}% smaller`);
