import { Box, Button, IconButton, Paper, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import trashIcon from '@iconify-icons/ph/trash-light';
import { Icon } from "@iconify/react";
import { extractApiErrorKey } from "@easy-messe/libs/utils";
import { useEffect, useState } from "react";
import { useIntl } from "react-intl";
import { toast } from "react-toastify";
import api, { apiErrorMessage } from "../../lib/api";

/** One row of an operator's cash-out fee grid: cashing out an amount in
 * [from, to] XAF costs pct% of it + fixed XAF, rounded up. */
interface Band { from: number; to: number; pct: number; fixed: number }

interface Grid {
    operator: 'MTN' | 'ORANGE';
    bands: Band[];
    maxRequest: number;
    updatedAt?: string;
}

const KNOWN_ERROR_KEYS = new Set(['invalidCashoutGrid'])
const BAND_FIELDS: (keyof Band)[] = ['from', 'to', 'pct', 'fixed']

/** Same rule as the backend's cashoutFee, for the live example only. */
function feeFor(amount: number, bands: Band[]): number | null {
    const band = bands.find((b) => amount >= b.from && amount <= b.to)
    return band ? Math.ceil(Number((band.pct / 100 * amount + band.fixed).toPrecision(12))) : null
}

/**
 * The MTN and Orange cash-out fee grids (GET /pricing/cashout-grids). The
 * platform pays this fee on every parish withdrawal, sending it on top of
 * the amount so the parish keeps the full amount after cashing out. Each
 * grid is saved whole (PUT /pricing/cashout-grids/:operator); the backend
 * checks bands are in order with no gap or overlap.
 */
export default function CashoutGridEditor() {
    const { formatMessage, formatNumber, formatDate } = useIntl()
    const [grids, setGrids] = useState<Grid[]>([])
    const [savingOperator, setSavingOperator] = useState<string | null>(null)

    useEffect(() => {
        api.get('/pricing/cashout-grids')
            .then(({ data }) => setGrids(data))
            .catch((error) => toast.error(apiErrorMessage(error, formatMessage({ id: 'loadErrorGeneric' }))))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const xaf = (amount: number) => formatNumber(amount, { style: 'currency', currency: 'xaf', maximumFractionDigits: 0 })

    const updateBands = (operator: Grid['operator'], update: (bands: Band[]) => Band[]) =>
        setGrids((current) => current.map((g) => g.operator === operator ? { ...g, bands: update(g.bands) } : g))

    const setValue = (operator: Grid['operator'], index: number, key: keyof Band, value: string) =>
        updateBands(operator, (bands) => bands.map((b, i) => i === index ? { ...b, [key]: Number(value) } : b))

    const addBand = (operator: Grid['operator']) =>
        updateBands(operator, (bands) => {
            const last = bands[bands.length - 1]
            const from = last ? last.to + 1 : 0
            return [...bands, { from, to: from, pct: 0, fixed: 0 }]
        })

    const removeBand = (operator: Grid['operator'], index: number) =>
        updateBands(operator, (bands) => bands.filter((_, i) => i !== index))

    const save = async (grid: Grid) => {
        setSavingOperator(grid.operator)
        try {
            const { data } = await api.put(`/pricing/cashout-grids/${grid.operator}`, { bands: grid.bands })
            setGrids((current) => current.map((g) => g.operator === grid.operator ? { ...g, ...data, updatedAt: new Date().toISOString() } : g))
            toast.success(formatMessage({ id: 'saved' }))
        } catch (error) {
            const key = extractApiErrorKey(error, KNOWN_ERROR_KEYS)
            toast.error(key ? formatMessage({ id: key }) : apiErrorMessage(error, formatMessage({ id: 'genericErrorMsg' })))
        } finally {
            setSavingOperator(null)
        }
    }

    return (
        <Paper sx={{ padding: 3, display: 'grid', rowGap: 3 }}>
            <Box>
                <Typography variant="h4">{formatMessage({ id: 'cashoutGridsTitle' })}</Typography>
                <Typography variant="body2" sx={{ color: 'var(--body)' }}>{formatMessage({ id: 'cashoutGridsHelp' })}</Typography>
            </Box>
            {grids.map((grid) => {
                const exampleFee = feeFor(10000, grid.bands)
                return (
                    <Box key={grid.operator} sx={{ display: 'grid', rowGap: 1 }}>
                        <Typography variant="h5">{grid.operator === 'MTN' ? 'MTN Mobile Money' : 'Orange Money'}</Typography>
                        {grid.updatedAt && (
                            <Typography variant="caption" sx={{ color: 'var(--body)' }}>
                                {formatMessage({ id: 'lastUpdated' })}: {formatDate(grid.updatedAt, { dateStyle: 'medium' })}
                            </Typography>
                        )}
                        <Table size="small">
                            <TableHead>
                                <TableRow>
                                    {BAND_FIELDS.map((key) => (
                                        <TableCell key={key}>{formatMessage({ id: `cashoutBand_${key}` })}</TableCell>
                                    ))}
                                    <TableCell />
                                </TableRow>
                            </TableHead>
                            <TableBody>
                                {grid.bands.map((band, index) => (
                                    <TableRow key={index}>
                                        {BAND_FIELDS.map((key) => (
                                            <TableCell key={key}>
                                                <TextField
                                                    type="number" size="small" value={band[key]}
                                                    onChange={(event) => setValue(grid.operator, index, key, event.target.value)}
                                                    inputProps={{ step: key === 'pct' ? '0.01' : '1', min: 0 }}
                                                />
                                            </TableCell>
                                        ))}
                                        <TableCell>
                                            <IconButton size="small" onClick={() => removeBand(grid.operator, index)} disabled={grid.bands.length === 1}>
                                                <Icon icon={trashIcon} fontSize={18} color="var(--error)" />
                                            </IconButton>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                        <Typography variant="body2">
                            {exampleFee !== null && formatMessage({ id: 'cashoutGridExample' }, { amount: xaf(10000), fee: xaf(exampleFee) })}
                            {' '}
                            {formatMessage({ id: 'cashoutGridMax' }, { max: xaf(grid.maxRequest) })}
                        </Typography>
                        <Box sx={{ display: 'flex', columnGap: 2 }}>
                            <Button variant="outlined" onClick={() => addBand(grid.operator)}>+ {formatMessage({ id: 'cashoutAddBand' })}</Button>
                            <Button variant="contained" onClick={() => save(grid)} disabled={savingOperator === grid.operator}>
                                {formatMessage({ id: savingOperator === grid.operator ? 'processing' : 'save' })}
                            </Button>
                        </Box>
                    </Box>
                )
            })}
        </Paper>
    );
}
