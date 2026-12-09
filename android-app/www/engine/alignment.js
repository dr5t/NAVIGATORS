






class PhoneVehicleAligner {
    static PROFILE_KEY = 'xmaps.calibration.v1';
    static MIN_RESTORE_CONFIDENCE = 0.6;
    static MOUNT_SHIFT_THRESHOLD = 0.35;

    constructor() {
        this.isAligned = false;
        this.confidence = 0;
        this.lockedAt = 0;
        this.mountDrift = 0;
        
        this.gravityAccumulator = [0, 0, 0];
        this.gravityCount = 0;
        this.gravityMagnitude = 0;
        
        this.forwardAccumulator = [0, 0, 0];
        this.forwardCount = 0;
        this.validForwardCount = 0;
        
        this.lastSpeed = -1;
        this.lastSpeedTime = 0;
        
        
        this.R = [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1]
        ];
        
        
        this.GRAVITY_SAMPLES_REQUIRED = 100; 
        this.FORWARD_SAMPLES_REQUIRED = 50;  
    }

    reset() {
        this.isAligned = false;
        this.confidence = 0;
        this.lockedAt = 0;
        this.mountDrift = 0;
        this.restGravity = 9.81;
        this.gravityAccumulator = [0, 0, 0];
        this.gravityCount = 0;
        this.gravityMagnitude = 0;
        this.forwardAccumulator = [0, 0, 0];
        this.forwardCount = 0;
        this.validForwardCount = 0;
        this.lastSpeed = -1;
    }

    clearProfile(storage) {
        this.reset();
        this.R = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
        if (storage) storage.removeItem(PhoneVehicleAligner.PROFILE_KEY);
    }

    saveProfile(storage) {
        if (!storage || !this.isAligned || this.confidence < PhoneVehicleAligner.MIN_RESTORE_CONFIDENCE) return false;
        if (!this._validProfile({ R: this.R, confidence: this.confidence, savedAt: 1 })) return false;
        storage.setItem(PhoneVehicleAligner.PROFILE_KEY, JSON.stringify({
            R: this.R,
            confidence: Number(this.confidence.toFixed(3)),
            gravityMagnitude: Number(this.gravityMagnitude.toFixed(3)),
            savedAt: Date.now()
        }));
        return true;
    }

    restoreProfile(storage) {
        if (!storage) return false;
        let profile;
        try {
            profile = JSON.parse(storage.getItem(PhoneVehicleAligner.PROFILE_KEY) || 'null');
        } catch (e) {
            storage.removeItem(PhoneVehicleAligner.PROFILE_KEY);
            return false;
        }
        if (!this._validProfile(profile)) {
            storage.removeItem(PhoneVehicleAligner.PROFILE_KEY);
            return false;
        }
        this.R = profile.R;
        this.confidence = profile.confidence;
        this.gravityMagnitude = profile.gravityMagnitude;
        this.lockedAt = profile.savedAt;
        this.isAligned = true;
        return true;
    }

    _validProfile(profile) {
        if (!profile || !Array.isArray(profile.R) || profile.R.length !== 3) return false;
        if (!Number.isFinite(profile.confidence) || profile.confidence < PhoneVehicleAligner.MIN_RESTORE_CONFIDENCE) return false;
        if (!Number.isFinite(profile.savedAt) || profile.savedAt <= 0) return false;
        const rows = profile.R.every(row => Array.isArray(row) && row.length === 3 && row.every(Number.isFinite));
        if (!rows) return false;
        const det =
            profile.R[0][0] * (profile.R[1][1] * profile.R[2][2] - profile.R[1][2] * profile.R[2][1]) -
            profile.R[0][1] * (profile.R[1][0] * profile.R[2][2] - profile.R[1][2] * profile.R[2][0]) +
            profile.R[0][2] * (profile.R[1][0] * profile.R[2][1] - profile.R[1][1] * profile.R[2][0]);
        return det > 0.95 && det < 1.05;
    }

    feed(accel, gnssSpeed, timestamp) {
        if (this.isAligned) {
            this._checkMount(accel, gnssSpeed);
            return true;
        }

        
        if (this.gravityCount < this.GRAVITY_SAMPLES_REQUIRED) {
            this.gravityAccumulator[0] += accel[0];
            this.gravityAccumulator[1] += accel[1];
            this.gravityAccumulator[2] += accel[2];
            this.gravityCount++;
            return false;
        }

        const Z = this._normalize([
            this.gravityAccumulator[0] / this.gravityCount,
            this.gravityAccumulator[1] / this.gravityCount,
            this.gravityAccumulator[2] / this.gravityCount
        ]);
        const gravityMean = Math.sqrt(
            (this.gravityAccumulator[0] / this.gravityCount) ** 2 +
            (this.gravityAccumulator[1] / this.gravityCount) ** 2 +
            (this.gravityAccumulator[2] / this.gravityCount) ** 2
        );
        this.gravityMagnitude = gravityMean;

        
        if (this.lastSpeed >= 0 && timestamp - this.lastSpeedTime > 0.1) {
            const accelMagnitude = (gnssSpeed - this.lastSpeed) / (timestamp - this.lastSpeedTime);
            
            
            if (accelMagnitude > 0.5 && gravityMean > 0) {
                this.validForwardCount++;
            }
            if (accelMagnitude > 0.5) {
                
                const dotZ = accel[0]*Z[0] + accel[1]*Z[1] + accel[2]*Z[2];
                const accelHoriz = [
                    accel[0] - dotZ * Z[0],
                    accel[1] - dotZ * Z[1],
                    accel[2] - dotZ * Z[2]
                ];
                
                this.forwardAccumulator[0] += accelHoriz[0];
                this.forwardAccumulator[1] += accelHoriz[1];
                this.forwardAccumulator[2] += accelHoriz[2];
                this.forwardCount++;
            }
        }
        
        this.lastSpeed = gnssSpeed;
        this.lastSpeedTime = timestamp;

        
        if (this.forwardCount >= this.FORWARD_SAMPLES_REQUIRED) {
            let X_raw = [
                this.forwardAccumulator[0] / this.forwardCount,
                this.forwardAccumulator[1] / this.forwardCount,
                this.forwardAccumulator[2] / this.forwardCount
            ];
            
            
            const dotXZ = X_raw[0]*Z[0] + X_raw[1]*Z[1] + X_raw[2]*Z[2];
            let X = this._normalize([
                X_raw[0] - dotXZ * Z[0],
                X_raw[1] - dotXZ * Z[1],
                X_raw[2] - dotXZ * Z[2]
            ]);
            
            
            let Y = this._normalize([
                Z[1]*X[2] - Z[2]*X[1],
                Z[2]*X[0] - Z[0]*X[2],
                Z[0]*X[1] - Z[1]*X[0]
            ]);
            
            
            this.R = [
                [X[0], X[1], X[2]],
                [Y[0], Y[1], Y[2]],
                [Z[0], Z[1], Z[2]]
            ];
            
            this.isAligned = true;
            this.lockedAt = Date.now();
            this.mountDrift = 0;
            this.restGravity = gravityMean;
            this.confidence = this._lockConfidence(gravityMean);
            return true;
        }

        return false;
    }

    _lockConfidence(gravityMean) {
        const gravityError = Math.abs(gravityMean - 9.81);
        const gravityScore = Math.max(0, 1 - gravityError / 1.5);
        const forwardScore = Math.min(1, this.validForwardCount / (this.FORWARD_SAMPLES_REQUIRED * 2));
        return Math.max(0, Math.min(1, 0.6 * gravityScore + 0.4 * forwardScore));
    }

    _checkMount(accel, gnssSpeed) {
        if (!(gnssSpeed >= 0) || !Number.isFinite(gnssSpeed)) return;
        const magnitude = Math.sqrt(accel[0] * accel[0] + accel[1] * accel[1] + accel[2] * accel[2]);
        if (!Number.isFinite(magnitude) || magnitude <= 0) return;
        if (Math.abs(magnitude - 9.81) / 9.81 > 0.35) return;
        const unit = [accel[0] / magnitude, accel[1] / magnitude, accel[2] / magnitude];
        const tilt = Math.abs(unit[0] * this.R[2][0] + unit[1] * this.R[2][1] + unit[2] * this.R[2][2]);
        const error = 1 - tilt;
        if (error < 0.08) {
            this.mountDrift = Math.max(0, this.mountDrift - 0.02);
            return;
        }
        this.mountDrift = this.mountDrift * 0.9 + error * 0.1;
        if (this.mountDrift > PhoneVehicleAligner.MOUNT_SHIFT_THRESHOLD) {
            this.reset();
            this.confidence = 0;
        }
    }

    rotate(vector3) {
        if (!this.isAligned) return vector3;
        
        return [
            this.R[0][0]*vector3[0] + this.R[0][1]*vector3[1] + this.R[0][2]*vector3[2],
            this.R[1][0]*vector3[0] + this.R[1][1]*vector3[1] + this.R[1][2]*vector3[2],
            this.R[2][0]*vector3[0] + this.R[2][1]*vector3[1] + this.R[2][2]*vector3[2]
        ];
    }
    
    _normalize(v) {
        const mag = Math.sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2]);
        if (mag === 0) return [0,0,0];
        return [v[0]/mag, v[1]/mag, v[2]/mag];
    }
}
