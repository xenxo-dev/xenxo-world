/**
 * Lo que contesta el lugar a LOCATE (dónde está alguien): lo recoge world-store y se lo pasa a quien
 * preguntó (world/meet.ts) sin que se importen el uno al otro.
 */
export const locateBus: { onLocated: ((p: { session_id: string; p: [number, number, number] }) => void) | null } = { onLocated: null };

/** Los LOCATE llevan este prefijo en su id: si no está, o se pregunta muy seguido, el error no va al chat. */
export const LOCATE_REF = "loc_";
