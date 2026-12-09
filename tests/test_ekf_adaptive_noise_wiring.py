import numpy as np

from src.navigation.adaptive_fusion import AdaptiveFusionEngine
from src.navigation.ekf import ExtendedKalmanFilter
from src.navigation.interfaces import AdaptiveNoiseParameters


def _params(pos=1.0, vel=1.0, q_pos=1.0, q_vel=1.0):
    return AdaptiveNoiseParameters(
        process_noise_scale_pos=q_pos,
        process_noise_scale_vel=q_vel,
        process_noise_scale_att=1.0,
        measurement_noise_scale_gnss_pos=pos,
        measurement_noise_scale_gnss_vel=vel,
        measurement_noise_scale_ai_vel=1.0,
        measurement_noise_scale_map=1.0,
    )


def test_process_noise_reflects_adaptive_scales():
    ekf = ExtendedKalmanFilter()
    baseline = ekf._build_process_noise().copy()
    ekf.apply_adaptive_noise(_params(q_pos=4.0, q_vel=2.0))
    scaled = ekf._build_process_noise()
    assert np.allclose(scaled[ekf.POS, ekf.POS], baseline[ekf.POS, ekf.POS] * 4.0)
    assert np.allclose(scaled[ekf.VEL, ekf.VEL], baseline[ekf.VEL, ekf.VEL] * 2.0)


def test_null_params_leave_process_noise_unchanged():
    ekf = ExtendedKalmanFilter()
    baseline = ekf._build_process_noise().copy()
    ekf.apply_adaptive_noise(None)
    assert np.allclose(ekf._build_process_noise(), baseline)
    assert ekf.adaptive_measurement_scale() == (1.0, 1.0)


def test_measurement_scale_is_non_degenerate():
    ekf = ExtendedKalmanFilter()
    ekf.apply_adaptive_noise(_params(pos=0.0, vel=-3.0))
    pos, vel = ekf.adaptive_measurement_scale()
    assert pos > 0.0
    assert vel > 0.0


def test_engine_output_is_consumable_by_ekf():
    engine = AdaptiveFusionEngine()
    params = engine.compute_adaptive_noise(gnss_trust=None)
    ekf = ExtendedKalmanFilter()
    ekf.apply_adaptive_noise(params)
    pos, vel = ekf.adaptive_measurement_scale()
    assert pos == params.measurement_noise_scale_gnss_pos
    assert vel == params.measurement_noise_scale_gnss_vel
    assert np.isfinite(ekf._build_process_noise()).all()
