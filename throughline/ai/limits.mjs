// How much one question may send. The page trims what it sends to fit; the server refuses anything larger, so nobody can
// use it to run up a bill.

export const LONGEST_QUESTION = 300;
export const MOST_PICKED = 3; // actions the AI may pick
export const MOST_FILES = 6; // files it may pick to read
export const LONGEST_LIST = 200_000; // characters: the names of every action and file
export const MOST_LINES = 2000; // of code
export const LONGEST_CODE = 200_000; // characters
export const LONGEST_LINE = 400; // the rest of a longer line, such as an inlined image, is cut
